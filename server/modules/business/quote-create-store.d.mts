// Type boundary for the canonical single-service quote store (quote-create-store.mjs).
// Inputs are validated at run time there; these types describe what callers get back.

export interface QuoteAmounts {
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
}

export interface CatalogueQuoteQueryClient {
  query(sql: string, values?: readonly unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

/** Column list for reading a quote row with camelCase names. */
export const quoteProjection: string;

/**
 * Exclusive tax in basis points with half-up rounding to whole cents. Throws RangeError when either input is not a
 * whole number in range (subtotal 0 to 2147483647, rate 0 to 10000) or the total exceeds 2147483647.
 */
export function quoteAmounts(subtotalCents: number, taxRateBps: number): QuoteAmounts;

/**
 * Creates (or replays by creation key) a one-service catalogue quote inside the caller's tenant transaction.
 * Resolves null when the client, property or service is not found for the company. The input is checked at run time.
 */
export function createCatalogueQuote(
  client: CatalogueQuoteQueryClient,
  companyId: string,
  input: unknown,
): Promise<{ created: boolean; quote: Record<string, unknown> } | null>;
