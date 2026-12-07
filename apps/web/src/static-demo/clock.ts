/**
 * The hosted demo's clock. The seeded history ("3 days ago", the last 90 days of a chart) is relative to the day it was recorded; opened
 * months later, the same data would look stale and the charts would be empty. This makes `new Date()` and `Date.now()` start at the
 * moment of the recording and run on from there. Dates that are written out (`new Date('2026-05-01')`) and timers are not changed.
 */
export function shiftedNow(recordedAt: number, loadedAt: number, now: number): number {
  return recordedAt + (now - loadedAt);
}

export function installClock(
  recordedAt: number,
  target: { Date: DateConstructor } = globalThis as unknown as { Date: DateConstructor },
): void {
  const Real = target.Date;
  const loadedAt = Real.now();
  if (!Number.isFinite(recordedAt) || recordedAt <= 0) return;
  const now = () => shiftedNow(recordedAt, loadedAt, Real.now());
  // A proxy rather than a subclass: dates made elsewhere stay `instanceof Date`, and every static (`Date.UTC`, `Date.parse`) is the real one.
  target.Date = new Proxy(Real, {
    construct: (real, args, newTarget) =>
      args.length === 0
        ? new real(now())
        : Reflect.construct(real, args, newTarget === undefined ? real : newTarget),
    apply: () => new Real(now()).toString(),
    get: (real, name, receiver) => (name === 'now' ? now : Reflect.get(real, name, receiver)),
  });
}
