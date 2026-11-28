// @vitest-environment jsdom
import { type ReactNode } from 'react';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider as JotaiProvider } from 'jotai';
import { formatUnits } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Chains from '@/lib/chains';

import { identityOnChain } from '@/test/fixtures';
import { ZSMB_ZIVOE_VAULT, type ZivoeVaultStatus, resolveTransactionIdentity } from '@/zivoe-vaults';

import { ZivoeVaultIdentityProvider } from '../zivoe-vault-provider';
import { EarnDialogProvider } from './_hooks/earn-dialog';
import { DepositFlow } from './deposit-flow';

const { USDC_ADDRESS, ROUTER_ADDRESS, BASE_USDC_ADDRESS, BASE_ROUTER_ADDRESS, USDT_ADDRESS } = vi.hoisted(() => ({
  USDC_ADDRESS: '0x3aaaa86458d576BafCB1B7eD290434F0696dA65c',
  ROUTER_ADDRESS: '0x792676c9B261B80BC3D7dD0f2D3A83d91A819BCD',
  // A second chain's instances — distinct addresses so a read against the
  // wrong chain's contracts cannot pass by coincidence.
  BASE_USDC_ADDRESS: '0xb0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0',
  BASE_ROUTER_ADDRESS: '0xb1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1',
  // A second stablecoin on the FIRST chain — its own Centrifuge vault, same router.
  USDT_ADDRESS: '0xf0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0'
}));

// The zSMB identity exactly as the app resolves it — no hand-rolled copy to
// drift (an earlier fixture here carried the router address as the vault's).
const TEST_IDENTITY = resolveTransactionIdentity(ZSMB_ZIVOE_VAULT, 'sepolia');

// A fresh jotai store per render: the shared selected-chain atom must not
// leak a selection from one test into the next. The atom also persists to
// localStorage, which test/setup.ts clears after each test — store freshness
// alone no longer isolates the selection.
function renderFlow(status: ZivoeVaultStatus = 'Open') {
  return render(
    <JotaiProvider>
      <ZivoeVaultIdentityProvider identities={[TEST_IDENTITY]} status={status}>
        <EarnDialogProvider>
          <DepositFlow />
        </EarnDialogProvider>
      </ZivoeVaultIdentityProvider>
    </JotaiProvider>
  );
}

const mocks = vi.hoisted(() => ({
  address: '0x1234567890abcdef1234567890abcdef12345678',
  allowance: 0n,
  allowanceIsError: false,
  refetchAllowance: vi.fn(),
  balanceIsError: false,
  refetchBalance: vi.fn(),
  accessIsAllowed: true,
  accessIsError: false,
  restriction: 'none',
  approve: vi.fn(),
  approveIsResetPending: false,
  capacity: 5_000000n,
  baseCapacity: 5_000000n,
  paysGasInAsset: false,
  capacityIsError: false,
  deposit: vi.fn(),
  depositVault: undefined as string | undefined,
  isDebouncing: false,
  previewError: undefined as string | undefined,
  previewIsError: false,
  previewIsFetching: false,
  previewRefetch: vi.fn(),
  previewShares: 1_230000000000000000n,
  staleDebouncedValue: undefined as string | undefined,
  usdcBalance: 10_000000n,
  baseUsdcBalance: 3_000000n,
  usdtBalance: 7_000000n,
  walletChainId: 11155111,
  switchChain: vi.fn(),
  isKycEnabled: true
}));

vi.mock('../kyc-flag-provider', () => ({ useIsKycEnabled: () => mocks.isKycEnabled }));

vi.mock('@zivoe/ui/core/sonner', () => ({ toast: vi.fn(), Toaster: () => null }));
// The whitelist callout's link to /verification; the real one needs a mounted app router.
vi.mock('@zivoe/ui/core/link', () => ({
  Link: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a>
}));
vi.mock('wagmi', () => ({
  useConnection: () => ({ chainId: mocks.walletChainId }),
  useSwitchChain: () => ({ mutate: mocks.switchChain, isPending: false })
}));
vi.mock('@/centrifuge', () => ({
  // Records the vault the write was built for: a form spending against the
  // selected coin but depositing into another vault would pass every other check.
  useDeposit: ({ identity }: { identity: { centrifugeVault: { address: string } } }) => ({
    isPending: false,
    isTxPending: false,
    mutate: (...args: Array<unknown>) => {
      mocks.depositVault = identity.centrifugeVault.address;
      mocks.deposit(...args);
    }
  }),
  useDepositPreview: ({ assets }: { assets: bigint }) => ({
    data: assets > 0n && !mocks.previewIsError ? { shares: mocks.previewShares } : undefined,
    error: mocks.previewError,
    isError: mocks.previewIsError,
    isFetching: mocks.previewIsFetching,
    refetch: mocks.previewRefetch
  }),
  isPriceUnavailableError: (error: unknown) => error === 'price-unavailable',
  useInvestorAccess: () =>
    mocks.accessIsError
      ? { data: undefined, isError: true, isFetching: false, isSuccess: false }
      : {
          data: {
            canReceiveShares: mocks.accessIsAllowed,
            canRequestRedemption: mocks.accessIsAllowed,
            restriction: mocks.restriction
          },
          isError: false,
          isFetching: false,
          isSuccess: true
        },
  useCentrifugeVaultCapacity: ({ centrifugeVault }: { centrifugeVault: { chain: string } }) =>
    mocks.capacityIsError
      ? { data: undefined, isError: true, isFetching: false, isPending: false, isSuccess: false }
      : {
          data: { maxDeposit: centrifugeVault.chain === 'base-sepolia' ? mocks.baseCapacity : mocks.capacity },
          isError: false,
          isFetching: false,
          isPending: false,
          isSuccess: true
        }
}));
vi.mock('@/hooks/useAccount', () => ({
  useAccount: () => ({ isPending: false, isDisconnected: false, address: mocks.address })
}));
vi.mock('@/hooks/useAllowance', () => ({
  checkHasEnoughAllowance: ({ allowance, amount }: { allowance?: bigint; amount?: bigint }) =>
    allowance !== undefined && amount !== undefined && allowance >= amount,
  useAllowance: () => ({
    data: mocks.allowanceIsError ? undefined : mocks.allowance,
    isFetching: false,
    isError: mocks.allowanceIsError,
    refetch: mocks.refetchAllowance
  })
}));
vi.mock('@/hooks/useApproveSpending', () => ({
  useApproveSpending: () => ({
    isPending: mocks.approveIsResetPending,
    isTxPending: mocks.approveIsResetPending,
    isResetPending: mocks.approveIsResetPending,
    mutate: mocks.approve
  })
}));
const balanceOf = vi.hoisted(
  () => (tokenAddress: string) =>
    tokenAddress === USDC_ADDRESS
      ? mocks.usdcBalance
      : tokenAddress === BASE_USDC_ADDRESS
        ? mocks.baseUsdcBalance
        : tokenAddress === USDT_ADDRESS
          ? mocks.usdtBalance
          : 0n
);
vi.mock('@/hooks/useBalance', () => ({
  useBalance: ({ tokenAddress }: { tokenAddress: string }) => ({
    data: mocks.balanceIsError ? undefined : balanceOf(tokenAddress),
    isError: mocks.balanceIsError,
    isFetching: false,
    isPending: false,
    refetch: mocks.refetchBalance
  }),
  useTokenBalances: () => (token: { tokenAddress: string }) => balanceOf(token.tokenAddress)
}));
vi.mock('@/hooks/useChainalysis', () => ({ useChainalysis: () => ({ isFetching: false }) }));
vi.mock('@/hooks/useDebouncedValue', () => ({
  useDebouncedValue: ({ value }: { value: string }) => ({
    debouncedValue: mocks.staleDebouncedValue ?? value,
    isDebouncing: mocks.isDebouncing
  })
}));
vi.mock('@/lib/analytics/use-analytics', () => ({ useAnalytics: () => ({ capture: vi.fn() }) }));
// The flows under test run on testnet identities, none of which pays gas in
// its deposit asset; the Arc case is stood in for by the mock.
vi.mock('@/lib/chains', async (importOriginal) => ({
  ...(await importOriginal<typeof Chains>()),
  isGasToken: () => mocks.paysGasInAsset
}));
vi.mock('@/components/connected-account', () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/components/token-info', () => ({
  getTokenInfo: (symbol: string) =>
    symbol === 'USDC'
      ? { label: 'USDC', description: 'USD Coin', icon: <span /> }
      : symbol === 'USDT'
        ? { label: 'USDT', description: 'Tether USD', icon: <span /> }
        : undefined
}));
vi.mock('./_components/input-extra-info', () => ({ InputExtraInfo: () => null }));
vi.mock('./_components/max-button', () => ({
  MaxButton: ({ balance, decimals, onPress }: { balance: bigint; decimals: number; onPress: (v: string) => void }) => (
    <button type="button" onClick={() => onPress(formatUnits(balance, decimals))}>
      Max
    </button>
  )
}));
vi.mock('./_components/token-display', () => ({ TokenDisplay: () => null }));
vi.mock('react-aria-components', () => ({
  Button: ({ children, onPress }: { children: ReactNode; onPress?: () => void }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
  // Only ever mounted inside the (null-mocked) mobile list — stubs so the
  // element types exist.
  ListBoxSection: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Header: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  // The picker's network filter; its own suite covers the selection semantics.
  ToggleButtonGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ToggleButton: ({ children }: { children: ReactNode | ((state: { isSelected: boolean }) => ReactNode) }) => (
    <button type="button">{typeof children === 'function' ? children({ isSelected: false }) : children}</button>
  )
}));
vi.mock('@zivoe/ui/core/button', () => ({
  Button: ({
    children,
    isDisabled,
    isPending,
    onPress,
    pendingContent
  }: {
    children?: ReactNode;
    isDisabled?: boolean;
    isPending?: boolean;
    onPress?: () => void;
    pendingContent?: ReactNode;
  }) => (
    <button type="button" disabled={isDisabled} onClick={onPress}>
      {isPending && pendingContent ? pendingContent : children}
    </button>
  )
}));
vi.mock('@zivoe/ui/core/input', () => ({
  Input: ({
    endContent,
    errorMessage,
    isDisabled,
    label,
    onChange,
    startContent,
    subContent,
    value
  }: {
    endContent?: ReactNode;
    errorMessage?: ReactNode;
    isDisabled?: boolean;
    label?: string;
    onChange?: (value: string) => void;
    startContent?: ReactNode;
    subContent?: ReactNode;
    value?: string;
  }) => (
    <label>
      {label}
      {startContent}
      <input
        aria-label={label}
        disabled={isDisabled}
        value={value ?? ''}
        onChange={(event) => onChange?.(event.target.value)}
      />
      {endContent}
      {subContent}
      {errorMessage ? <span>{errorMessage}</span> : null}
    </label>
  )
}));
vi.mock('@zivoe/ui/core/dialog', () => ({
  Dialog: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogContent: ({ children }: { children: ReactNode | ((input: { close: () => void }) => ReactNode) }) => (
    <div>{typeof children === 'function' ? children({ close: vi.fn() }) : children}</div>
  ),
  DialogContentBox: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <div>{children}</div>
}));
vi.mock('@zivoe/ui/core/select', () => ({
  Select: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectItem: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  // The mobile list mirrors the dialog's rows; rendering both would double
  // every row's text, so the suites assert on the dialog alone.
  SelectListBox: () => null,
  SelectPopover: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  // Honors isDisabled: the chain-selector gating tests assert on it.
  SelectTrigger: ({ children, isDisabled }: { children: ReactNode; isDisabled?: boolean }) => (
    <button type="button" disabled={isDisabled}>
      {children}
    </button>
  ),
  SelectValue: () => null
}));
vi.mock('@zivoe/ui/core/callout', () => ({
  Callout: ({ children }: { children: ReactNode }) => <div>{children}</div>
}));
vi.mock('@zivoe/ui/core/skeleton', () => ({ Skeleton: () => <span>Loading preview</span> }));
vi.mock('@zivoe/ui/icons', async () => (await import('@/test/icon-mocks')).ICON_BARREL_MOCK);

function getInput(label: string): HTMLInputElement {
  const input = screen.getByLabelText(label);
  if (!(input instanceof HTMLInputElement)) throw new Error(`${label} is not an input`);
  return input;
}

function getButton(name: string): HTMLButtonElement {
  const button = screen.getByRole('button', { name });
  if (!(button instanceof HTMLButtonElement)) throw new Error(`${name} is not a button`);
  return button;
}

function enterAmount(value: string) {
  fireEvent.change(getInput('Deposit'), { target: { value } });
}

async function press(name: string) {
  await act(async () => {
    fireEvent.click(getButton(name));
  });
}

/** One baseline for both suites — the mock surface is shared, so its reset must be too. */
function resetMocks() {
  vi.clearAllMocks();
  mocks.isKycEnabled = true;
  mocks.depositVault = undefined;
  mocks.address = '0x1234567890abcdef1234567890abcdef12345678';
  mocks.allowance = 0n;
  mocks.allowanceIsError = false;
  mocks.balanceIsError = false;
  mocks.paysGasInAsset = false;
  mocks.approveIsResetPending = false;
  mocks.accessIsAllowed = true;
  mocks.accessIsError = false;
  mocks.restriction = 'none';
  mocks.capacity = 5_000000n;
  mocks.baseCapacity = 5_000000n;
  mocks.capacityIsError = false;
  mocks.isDebouncing = false;
  mocks.previewError = undefined;
  mocks.previewIsError = false;
  mocks.previewIsFetching = false;
  mocks.staleDebouncedValue = undefined;
  mocks.usdcBalance = 10_000000n;
  mocks.baseUsdcBalance = 3_000000n;
  mocks.usdtBalance = 7_000000n;
  mocks.walletChainId = 11155111;
}

describe('DepositFlow', () => {
  afterEach(cleanup);

  beforeEach(resetMocks);

  it('never renders or enables an old quote during the debounce window', () => {
    // Typed 2 while the debounced value still says 1 — the stale quote and
    // Approve must not surface.
    mocks.isDebouncing = true;
    mocks.staleDebouncedValue = '1';
    renderFlow();

    enterAmount('2');

    expect(getInput('Estimated receive').value).toBe('');
    expect(screen.getAllByText('Loading preview').length).toBeGreaterThan(0);
    expect(getButton('Estimating zSMB...').disabled).toBe(true);
  });

  it('offers no deposit action while a Zivoe Vault is deploying', () => {
    renderFlow('Deploying');

    expect(getButton('Deposits Disabled').disabled).toBe(true);
    expect(screen.getByText('Deposits are currently disabled, redemptions are enabled.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Deposit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    // Nothing to enter an amount for.
    expect(getInput('Deposit').disabled).toBe(true);
  });

  it('sends a wallet the vault does not admit to get whitelisted, leaving the form open', () => {
    mocks.accessIsAllowed = false;
    mocks.restriction = 'not-member';
    renderFlow();
    enterAmount('1');

    // Whitelisting follows verification, and /verification knows each investor's next step.
    expect(screen.getByRole('link', { name: 'Get whitelisted' }).getAttribute('href')).toBe('/verification');
    expect(screen.getByText(/You must be whitelisted to interact with this vault/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deposit' })).toBeNull();
    // A "not yet": sizing a deposit stays open.
    expect(getInput('Deposit').disabled).toBe(false);
    expect(mocks.approve).not.toHaveBeenCalled();
    expect(mocks.deposit).not.toHaveBeenCalled();
  });

  it('keeps the pre-KYC dead end for a wallet the vault does not admit while the kyc flag is off', () => {
    mocks.isKycEnabled = false;
    mocks.accessIsAllowed = false;
    mocks.restriction = 'not-member';
    renderFlow();

    expect(getButton('Wallet Not Whitelisted').disabled).toBe(true);
    expect(screen.getByText(/to request access/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Get whitelisted' })).toBeNull();
    expect(getInput('Deposit').disabled).toBe(true);
  });

  it('names a frozen wallet as frozen rather than as unadmitted', async () => {
    // Freeze and a missing admission produce the identical on-chain verdicts,
    // so the reason is the only thing that can tell the user which it is —
    // and the two have different routes back.
    mocks.accessIsAllowed = false;
    mocks.restriction = 'frozen';
    renderFlow();
    enterAmount('1');

    expect(getButton('Wallet Frozen').disabled).toBe(true);
    expect(screen.getByText(/This wallet is frozen on this chain/)).toBeTruthy();
    expect(screen.queryByText(/You must be whitelisted/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Get whitelisted' })).toBeNull();
    // A settled answer: nothing to enter an amount for.
    expect(getInput('Deposit').disabled).toBe(true);
  });

  it('falls back to the whitelist copy when the reason is unknown', async () => {
    // An unexplained refusal still blocks; it just cannot claim a cause.
    mocks.accessIsAllowed = false;
    mocks.restriction = 'unknown';
    renderFlow();

    expect(screen.getByRole('link', { name: 'Get whitelisted' }).getAttribute('href')).toBe('/verification');
    expect(screen.getByText(/You must be whitelisted to interact with this vault/)).toBeTruthy();
  });

  it('leaves the action live on a failed access read', async () => {
    // A fetch failure is not a verdict, so it neither names the wallet nor
    // takes the action away. The exact-call simulation is the authoritative
    // pre-sign gate and decodes the real revert if the vault does refuse.
    mocks.accessIsError = true;
    renderFlow();
    enterAmount('1');

    expect(getButton('Approve').disabled).toBe(false);
    expect(getInput('Deposit').disabled).toBe(false);
    expect(screen.queryByText(/You must be whitelisted/)).toBeNull();

    await press('Approve');

    expect(mocks.approve).toHaveBeenCalled();
  });

  it('drops the capacity cap but withholds Approve when the capacity read fails', async () => {
    // With no capacity there is nothing to validate against, so the cap simply
    // stops applying — 7 USDC clears a form that a successful 5 USDC read
    // would reject. The action stays live as Deposit, whose exact-call
    // simulation re-resolves the chain config before anything is signed —
    // but Approve is withheld: an approval signs clean against any spender,
    // so it demands the resolution proof that capacity's success carries.
    mocks.capacityIsError = true;

    renderFlow();
    // The resolver is async: without the await the message has not had a chance
    // to land, and asserting its absence would pass whatever the cap did.
    await act(async () => enterAmount('7'));

    expect(screen.queryByText(/exceeds current vault capacity/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(getButton('Deposit').disabled).toBe(false);
  });

  it('withholds Approve and Deposit while the allowance read has failed, and retries it on press', async () => {
    mocks.allowanceIsError = true;

    renderFlow();
    await act(async () => enterAmount('7'));

    expect(screen.getByText(/Could not check your USDC approval/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deposit' })).toBeNull();

    await press('Retry');
    expect(mocks.refetchAllowance).toHaveBeenCalledTimes(1);
  });

  it('withholds Approve and Deposit while the balance read has failed, and retries it on press', async () => {
    mocks.balanceIsError = true;

    renderFlow();
    await act(async () => enterAmount('7'));

    expect(screen.getByText(/Could not load your USDC balance/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deposit' })).toBeNull();

    await press('Retry');
    expect(mocks.refetchBalance).toHaveBeenCalledTimes(1);
  });

  it('names the allowance reset while it runs, before the approve is offered', async () => {
    // The button must not contradict the "Resetting USDC approval..." toast.
    mocks.approveIsResetPending = true;

    renderFlow();
    await act(async () => enterAmount('7'));

    expect(screen.getByRole('button', { name: 'Resetting USDC approval...' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approving USDC...' })).toBeNull();
  });

  it('names no Retry while the wallet must switch chains first', async () => {
    // The switch is the action on screen; a callout telling the user to retry
    // would point at a control that is not there.
    mocks.allowanceIsError = true;
    mocks.walletChainId = 84532;

    renderFlow();
    await act(async () => enterAmount('7'));

    expect(getButton('Switch to Ethereum')).toBeTruthy();
    expect(screen.queryByText(/Could not check your USDC approval/)).toBeNull();
  });

  it('shows a retry action when the estimate fails and refetches on press', async () => {
    mocks.previewIsError = true;
    renderFlow();
    enterAmount('1');

    expect(getInput('Estimated receive').value).toBe('');
    expect(screen.getByText(/Unable to estimate zSMB/)).toBeTruthy();
    expect(getButton('Approve').disabled).toBe(true);

    await press('Retry');

    expect(mocks.previewRefetch).toHaveBeenCalledTimes(1);
  });

  it('drops back into the loading presentation while a retry is in flight', () => {
    mocks.previewIsError = true;
    mocks.previewIsFetching = true;
    renderFlow();
    enterAmount('1');

    expect(screen.queryByText(/Unable to estimate zSMB/)).toBeNull();
    expect(screen.getAllByText('Loading preview').length).toBeGreaterThan(0);
    expect(getButton('Estimating zSMB...').disabled).toBe(true);
  });

  it('shows the price-unavailable copy and still offers a retry', () => {
    mocks.previewIsError = true;
    mocks.previewError = 'price-unavailable';
    renderFlow();
    enterAmount('1');

    expect(screen.getByText('Deposits are currently unavailable.')).toBeTruthy();
    expect(getButton('Retry')).toBeTruthy();
    expect(getButton('Approve').disabled).toBe(true);
  });

  it('approves the exact USDC amount for the VaultRouter before exposing deposit', async () => {
    renderFlow();
    enterAmount('1');

    expect(getInput('Estimated receive').value).toBe('1.23');

    await press('Approve');

    expect(mocks.approve).toHaveBeenCalledWith(
      expect.objectContaining({
        contract: USDC_ADDRESS,
        spender: ROUTER_ADDRESS,
        amount: 1_000000n,
        name: 'USDC',
        successMessage: 'You can now deposit USDC.'
      })
    );
    expect(mocks.deposit).not.toHaveBeenCalled();
  });

  it('deposits with the current quote, keeps failures retryable, and clears only on success', async () => {
    mocks.allowance = 2_000000n;
    renderFlow();
    enterAmount('1');

    await press('Deposit');

    expect(mocks.deposit).toHaveBeenCalledWith(
      { assets: 1_000000n, previewShares: mocks.previewShares },
      expect.objectContaining({ onSuccess: expect.any(Function) })
    );

    // A failed transaction leaves the amount in place for a retry. The
    // mutation resolves reverted receipts as success too — only a confirmed
    // receipt may clear the form.
    expect(getInput('Deposit').value).toBe('1');

    const options = mocks.deposit.mock.calls[0]?.[1] as {
      onSuccess: (data: { receipt: { status: 'success' | 'reverted' } }) => void;
    };
    act(() => options.onSuccess({ receipt: { status: 'reverted' } }));
    expect(getInput('Deposit').value).toBe('1');
    act(() => options.onSuccess({ receipt: { status: 'success' } }));
    expect(getInput('Deposit').value).toBe('');
  });

  it("drops the previous wallet's validation error when the wallet changes", async () => {
    // The balance rule is wallet-scoped, so its verdict must not outlive the
    // wallet it was about — the redeem tab already behaves this way.
    mocks.usdcBalance = 0n;
    const { rerender } = renderFlow();
    // The resolver is async, so the message lands a microtask after the change.
    await act(async () => enterAmount('1'));

    expect(screen.getByText('Deposit amount exceeds balance')).toBeTruthy();

    mocks.usdcBalance = 10_000000n;
    mocks.address = '0xabcdef1234567890abcdef1234567890abcdef12';
    // Rooted at JotaiProvider like renderFlow, so React UPDATES the mounted
    // tree — a changed root type would remount a fresh form, passing this
    // test vacuously without exercising the error-clearing effect.
    rerender(
      <JotaiProvider>
        <ZivoeVaultIdentityProvider identities={[TEST_IDENTITY]} status="Open">
          <EarnDialogProvider>
            <DepositFlow />
          </EarnDialogProvider>
        </ZivoeVaultIdentityProvider>
      </JotaiProvider>
    );

    expect(screen.queryByText('Deposit amount exceeds balance')).toBeNull();
  });

  it('caps Max at vault capacity', () => {
    renderFlow();

    // Wallet holds 10 USDC but the vault only accepts 5 more.
    fireEvent.click(getButton('Max'));
    expect(getInput('Deposit').value).toBe('5');
  });

  it('offers no deposit action at all when the vault has no capacity', () => {
    // An Zivoe-Vault-level fact, so it reads like one: a named action and a
    // callout, not a validation error against an amount nobody has typed.
    mocks.capacity = 0n;
    renderFlow();

    expect(getButton('Deposits Unavailable').disabled).toBe(true);
    expect(screen.getByText('Deposits are currently unavailable, redemptions are enabled.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deposit' })).toBeNull();
    // Nothing to enter an amount for.
    expect(getInput('Deposit').disabled).toBe(true);
  });
});

describe('DepositFlow across two chains', () => {
  afterEach(cleanup);

  beforeEach(resetMocks);

  // The second chain's identity: same class, its own Centrifuge-vault, deposit
  // asset and router instances.
  const BASE_IDENTITY = identityOnChain(TEST_IDENTITY, 'base-sepolia', {
    address: '0xb3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3',
    asset: { address: BASE_USDC_ADDRESS as `0x${string}`, symbol: 'USDC', decimals: 6 },
    vaultRouterAddress: BASE_ROUTER_ADDRESS as `0x${string}`,
    shareClass: { shareTokenAddress: '0xb2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2' }
  });

  function renderTwoChainFlow() {
    return render(
      <JotaiProvider>
        <ZivoeVaultIdentityProvider identities={[TEST_IDENTITY, BASE_IDENTITY]} status="Open">
          <EarnDialogProvider>
            <DepositFlow />
          </EarnDialogProvider>
        </ZivoeVaultIdentityProvider>
      </JotaiProvider>
    );
  }

  it("lists one USDC row per live chain, each with that chain's own balance", () => {
    renderTwoChainFlow();

    expect(screen.getByText('USDC on Ethereum')).toBeTruthy();
    expect(screen.getByText('USDC on Base')).toBeTruthy();
    // Selector row details read each chain's own USDC instance.
    expect(screen.getByText('10.00')).toBeTruthy();
    expect(screen.getByText('3.00')).toBeTruthy();
  });

  it('lists the chain holding more of the coin first, and keeps the selection where it was', () => {
    mocks.baseUsdcBalance = 30_000000n;
    renderTwoChainFlow();

    const rows = screen.getAllByText(/USDC on /).map((row) => row.textContent);
    expect(rows).toEqual(['USDC on Base', 'USDC on Ethereum']);
    // Ordering is presentation: the default selection is still the catalog's first vault.
    expect(screen.getAllByRole('button', { name: 'USDC Ethereum' }).length).toBeGreaterThan(0);
  });

  it('swaps the action for a network switch when the wallet sits on another chain than the selected one', async () => {
    renderTwoChainFlow();

    // Wallet is on sepolia; selecting the Base row must not silently send a
    // sepolia transaction — the primary action becomes the switch.
    await press('USDC on Base USD Coin Balance: 3.00');

    const switchButton = getButton('Switch to Base');
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deposit' })).toBeNull();

    await act(async () => {
      fireEvent.click(switchButton);
    });
    expect(mocks.switchChain).toHaveBeenCalledWith({ chainId: 84532 });
  });

  it("approves against the selected chain's own USDC and router once the wallet is there", async () => {
    mocks.walletChainId = 84532;
    renderTwoChainFlow();

    await press('USDC on Base USD Coin Balance: 3.00');
    await act(async () => enterAmount('1'));
    await press('Approve');

    expect(mocks.approve).toHaveBeenCalledWith(
      expect.objectContaining({
        chain: 'base-sepolia',
        contract: BASE_USDC_ADDRESS,
        spender: BASE_ROUTER_ADDRESS
      })
    );
  });

  it('keeps the chain selector usable when the selected chain blocks deposits', async () => {
    // No capacity and not whitelisted are verdicts about the SELECTED chain —
    // switching chains is the way out, so they must not freeze the selector
    // even though the form itself locks.
    mocks.capacity = 0n;
    mocks.accessIsAllowed = false;
    renderTwoChainFlow();

    // The trigger's accessible name is the token label plus the selected
    // chain's display label (sepolia advertises its Ethereum family).
    const triggers = screen.getAllByRole('button', { name: 'USDC Ethereum' });
    expect(triggers.length).toBeGreaterThan(0);
    for (const trigger of triggers) expect(trigger.hasAttribute('disabled')).toBe(false);

    // Selecting the other chain still works and swaps the CTA to the switch.
    await press('USDC on Base USD Coin Balance: 3.00');
    expect(getButton('Switch to Base')).toBeTruthy();
  });
});

describe('DepositFlow with two stablecoins on one chain', () => {
  afterEach(cleanup);

  beforeEach(resetMocks);

  // The same chain's second Centrifuge vault: its own address and deposit
  // asset, the chain's share token and router unchanged.
  const USDT_IDENTITY = identityOnChain(TEST_IDENTITY, 'sepolia', {
    address: '0xc3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3',
    // Marked legacy like Ethereum-mainnet USDT, so the approve call must
    // carry what the reset decision needs.
    asset: { address: USDT_ADDRESS as `0x${string}`, symbol: 'USDT', decimals: 6, approval: 'legacy' }
  });

  function renderTwoAssetFlow() {
    return render(
      <JotaiProvider>
        <ZivoeVaultIdentityProvider identities={[TEST_IDENTITY, USDT_IDENTITY]} status="Open">
          <EarnDialogProvider>
            <DepositFlow />
          </EarnDialogProvider>
        </ZivoeVaultIdentityProvider>
      </JotaiProvider>
    );
  }

  it("lists both coins under the chain, each with the wallet's balance of that coin", () => {
    renderTwoAssetFlow();

    expect(screen.getByText('USDC on Ethereum')).toBeTruthy();
    expect(screen.getByText('USDT on Ethereum')).toBeTruthy();
    expect(screen.getByText('10.00')).toBeTruthy();
    expect(screen.getByText('7.00')).toBeTruthy();
  });

  it('orders the coins within the chain by balance, largest first', () => {
    mocks.usdtBalance = 20_000000n;
    renderTwoAssetFlow();

    expect(screen.getAllByText(/ on Ethereum/).map((row) => row.textContent)).toEqual([
      'USDT on Ethereum',
      'USDC on Ethereum'
    ]);
  });

  it('orders by amount, not raw units, when the coins have different decimals', () => {
    // An 18-decimal coin (BNB Smart Chain's USDC) holding 7 units has a raw
    // balance a trillion times USDC's 10.00 — it must still sort second.
    const usdt18 = identityOnChain(TEST_IDENTITY, 'sepolia', {
      address: USDT_IDENTITY.centrifugeVault.address,
      asset: { ...USDT_IDENTITY.centrifugeVault.asset, decimals: 18 }
    });
    mocks.usdtBalance = 7n * 10n ** 18n;
    render(
      <JotaiProvider>
        <ZivoeVaultIdentityProvider identities={[TEST_IDENTITY, usdt18]} status="Open">
          <EarnDialogProvider>
            <DepositFlow />
          </EarnDialogProvider>
        </ZivoeVaultIdentityProvider>
      </JotaiProvider>
    );

    expect(screen.getAllByText(/ on Ethereum/).map((row) => row.textContent)).toEqual([
      'USDC on Ethereum',
      'USDT on Ethereum'
    ]);
  });

  it("opens on the chain's default (first) coin and needs no network switch to change coin", async () => {
    renderTwoAssetFlow();

    // USDC first: the catalog order is the default.
    expect(screen.getAllByRole('button', { name: 'USDC Ethereum' }).length).toBeGreaterThan(0);

    await press('USDT on Ethereum Tether USD Balance: 7.00');

    // Same chain, so the action stays a deposit action — never the switch.
    expect(screen.getAllByRole('button', { name: 'USDT Ethereum' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /Switch to/ })).toBeNull();
    expect(getButton('Deposit')).toBeTruthy();
  });

  it("approves and spends the selected coin against the chain's router, forwarding its approval mode and allowance", async () => {
    // A leftover allowance below the amount: still an Approve, and exactly
    // the case a legacy token needs the reset for.
    mocks.allowance = 500000n;
    renderTwoAssetFlow();

    await press('USDT on Ethereum Tether USD Balance: 7.00');
    await act(async () => enterAmount('1'));
    await press('Approve');

    expect(mocks.approve).toHaveBeenCalledWith(
      expect.objectContaining({
        chain: 'sepolia',
        contract: USDT_ADDRESS,
        spender: ROUTER_ADDRESS,
        name: 'USDT',
        approval: 'legacy',
        allowance: 500000n,
        successMessage: 'You can now deposit USDT.'
      })
    );
  });

  it("deposits into the selected coin's Centrifuge vault, not the chain's default", async () => {
    mocks.allowance = 2_000000n;
    renderTwoAssetFlow();

    await press('USDT on Ethereum Tether USD Balance: 7.00');
    await act(async () => enterAmount('1'));
    await press('Deposit');

    expect(mocks.deposit).toHaveBeenCalledTimes(1);
    expect(mocks.depositVault).toBe(USDT_IDENTITY.centrifugeVault.address);
  });

  it('validates the amount against the selected coin, and Max fills its balance', async () => {
    mocks.capacity = 100_000000n;
    renderTwoAssetFlow();

    await press('USDT on Ethereum Tether USD Balance: 7.00');

    fireEvent.click(getButton('Max'));
    expect(getInput('Deposit').value).toBe('7');

    await act(async () => enterAmount('8'));
    expect(screen.getByText('Deposit amount exceeds balance')).toBeTruthy();
  });

  it('offers no Max and says why where the coin pays the gas, as on Arc', async () => {
    mocks.paysGasInAsset = true;
    renderTwoAssetFlow();

    expect(screen.queryByRole('button', { name: 'Max' })).toBeNull();
    expect(screen.getByText('Maintain enough USDC balance when depositing to cover gas fees.')).toBeTruthy();
  });

  it('starts the amount over when the coin changes, so an 18-decimal value is never rounded into a 6-decimal coin', async () => {
    // Ethereum-style pairing: an 18-decimal coin beside 6-decimal USDC.
    const usdt18 = identityOnChain(TEST_IDENTITY, 'sepolia', {
      address: USDT_IDENTITY.centrifugeVault.address,
      asset: { address: USDT_ADDRESS as `0x${string}`, symbol: 'USDT', decimals: 18 }
    });
    render(
      <JotaiProvider>
        <ZivoeVaultIdentityProvider identities={[usdt18, TEST_IDENTITY]} status="Open">
          <EarnDialogProvider>
            <DepositFlow />
          </EarnDialogProvider>
        </ZivoeVaultIdentityProvider>
      </JotaiProvider>
    );

    // Seven decimals are fine for the 18-decimal coin; viem would round them
    // to 0.123457 for USDC while the field kept showing 0.1234567.
    await act(async () => enterAmount('0.1234567'));
    expect(getInput('Deposit').value).toBe('0.1234567');

    await press('USDC on Ethereum USD Coin Balance: 10.00');

    expect(getInput('Deposit').value).toBe('');
  });
});
