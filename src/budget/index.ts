/**
 * Every rate and spend cap in Login. A caller names a budget and who spends from it; this module counts, refuses,
 * refunds, hides who spent behind a keyed hash, and prunes.
 *
 * - `claimBudget` spends one use, or returns undefined when a cap is reached. Its claim can be released, which gives
 *   the use back. Simultaneous claims can never pass a cap together.
 * - `dailyCap` reads an Operator's cap: a whole number, where 0 stops everything, or the default when unset or malformed.
 * - `budgetRetentionStatements` joins the daily retention batch.
 */
export { budgetRetentionStatements, claimBudget, clientIp, dailyCap, type Budget, type Claim } from './internal/budget.ts';
