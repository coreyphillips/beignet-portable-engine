import type { SpliceOutQuoteResult, SpliceOutQuoteSnapshot } from './types';
export type { SpliceOutQuoteResult, SpliceOutQuoteSnapshot } from './types';

/** Computes an exact quote on a worker from the live engine's public snapshot. */
export declare function calculateSpliceOutQuote(snapshot: SpliceOutQuoteSnapshot): SpliceOutQuoteResult;
