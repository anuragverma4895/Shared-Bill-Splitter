/**
 * Splits a positive integer total in cents across `memberCount` members.
 * Any remainder cents are distributed one by one to the earliest members.
 */
export function splitAmountCents(totalCents: number, memberCount: number): number[] {
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) {
    throw new RangeError('totalCents must be a positive safe integer')
  }
  if (!Number.isSafeInteger(memberCount) || memberCount <= 0) {
    throw new RangeError('memberCount must be a positive safe integer')
  }
  const base = Math.floor(totalCents / memberCount)
  const extra = totalCents % memberCount
  return Array.from({ length: memberCount }, (_, index) => base + (index < extra ? 1 : 0))
}
