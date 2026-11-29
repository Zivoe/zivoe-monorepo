import { type DepositAssetSymbol, type ShareClassSymbol } from '@zivoe/centrifuge-indexer';
import { legalDocUrl } from '@zivoe/ui/lib/legal-docs';

import { env } from '@/env';

/** Every catalogued deposit asset symbol — grows with the catalog, never by hand. */
export type DepositToken = DepositAssetSymbol;

/**
 * The deposit assets the display maps (token info, receipt icons) carry: the
 * catalog's, plus USDT, whose vaults are retired for now but expected back.
 * Past USDT deposits in the activity feed still resolve their icon through
 * it. Drop the extra only once a USDT vault is live again.
 */
export type DisplayedDepositToken = DepositToken | 'USDT';

/** Every catalogued share token symbol — grows with the catalog, never by hand. */
export type ShareToken = ShareClassSymbol;

/** Any token the product displays — deposit assets and share tokens (the portfolio lists both). */
export type Token = DepositToken | ShareToken;

/** The legal PDFs in force (LATEST_LEGAL_DOCS_VERSION). */
export const LINKS = {
  TERMS_OF_USE: legalDocUrl({ doc: 'termsOfUse' }),
  PRIVACY_POLICY: legalDocUrl({ doc: 'privacyPolicy' }),
  ELECTRONIC_CONSENT: legalDocUrl({ doc: 'electronicConsent' })
};

export const WITH_TURNSTILE = env.NEXT_PUBLIC_ENV === 'production';
