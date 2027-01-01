export type RenewalAvailability = 'scheduled' | 'payment' | 'unavailable' | 'unknown'

export function renewalAvailability(status: string | null | undefined, end: string | null | undefined,
  deleteAt: string | null | undefined, now: number): RenewalAvailability {
  const deletion = deleteAt ? Date.parse(deleteAt) : NaN
  if (status === 'deleted' || (Number.isFinite(deletion) && deletion <= now)) return 'unavailable'
  if (status !== 'active' && status !== 'read_only') return 'unknown'
  const expiry = end ? Date.parse(end) : NaN
  return Number.isFinite(expiry) && expiry > now ? 'scheduled' : 'payment'
}

export function estimateRenewalEnd(end: string | null, days: number, now: number): string {
  const parsed = end ? Date.parse(end) : NaN
  return new Date(Math.max(Number.isFinite(parsed) ? parsed : now, now) + days * 86400000).toISOString()
}

export function cloudDaysRemaining(end: string | null | undefined, now: number): number | null {
  const parsed = end ? Date.parse(end) : NaN
  if (!Number.isFinite(parsed)) return null
  return Math.max(0, Math.ceil((parsed - now) / 86400000))
}

export function isPayPalApprovalUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password &&
      (url.hostname === "paypal.com" || url.hostname.endsWith(".paypal.com"));
  } catch { return false; }
}
