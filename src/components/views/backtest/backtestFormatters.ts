import type { WilsonConfidenceInterval } from '../../../types/backtest';
import type { EvaluationOutcome } from '../../../types/macro';

/**
 * Pure display formatters for pre-computed backtest metrics.
 * Never computes, imputes, or substitutes statistical metrics in the UI.
 */

export function formatPct(
  value: number | null | undefined,
  decimals = 1,
): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }
  const pct = value * 100;
  return `${pct.toFixed(decimals)}%`;
}

export function formatSignedPctValue(
  value: number | null | undefined,
  decimals = 3,
): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(decimals)}%`;
}

export function formatMetricNumber(
  value: number | null | undefined,
  decimals = 3,
): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }
  const normalized = Object.is(value, -0) ? 0 : value;
  return normalized.toFixed(decimals);
}

export function formatSignedMetricNumber(
  value: number | null | undefined,
  decimals = 3,
): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '—';
  }
  const normalized = Object.is(value, -0) ? 0 : value;
  const sign = normalized > 0 ? '+' : '';
  return `${sign}${normalized.toFixed(decimals)}`;
}

export function formatWilsonCi(
  ci: WilsonConfidenceInterval | null | undefined,
): string {
  if (!ci) {
    return '—';
  }
  return `[${formatPct(ci.lower)}, ${formatPct(ci.upper)}] (95% CI, n=${ci.sampleSize})`;
}

export function formatUtcTimestamp(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) {
    return 'Invalid / unavailable';
  }
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) {
    return 'Invalid / unavailable';
  }
  return date.toISOString();
}

export function formatOutcomeLabel(outcome: EvaluationOutcome): string {
  switch (outcome) {
    case 'correct':
      return 'Correct';
    case 'incorrect':
      return 'Incorrect';
    case 'inconclusive':
      return 'Inconclusive';
    case 'pending':
      return 'Pending';
  }
}

export function outcomeTextClass(outcome: EvaluationOutcome): string {
  switch (outcome) {
    case 'correct':
      return 'text-emerald-300';
    case 'incorrect':
      return 'text-red-300';
    case 'inconclusive':
      return 'text-[#D4AF68]';
    case 'pending':
      return 'text-[#8B929E]';
  }
}
