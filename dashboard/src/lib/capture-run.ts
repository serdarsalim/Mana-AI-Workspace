// One night's memory captures (scripts/distill.ts). A source whose capture
// fails is already kept on disk as queued by the memory service, and the
// run's closing /api/memory/retry gives it another try. So one failure must
// not stop the run: before 2026-12-03 the first failed capture aborted it,
// and every source after it that night was skipped (5 of 30 nights in
// November). Only an unreachable memory service stops the run early, since
// then nothing gets kept and every further call would just wait out its
// timeout.

export class MemoryServiceError extends Error {
  constructor(public status: number) { super(`Memory service returned ${status}`); }
}

export interface CaptureRunResult { attempted: number; failed: number; unreachable: number }

const MAX_UNREACHABLE_IN_A_ROW = 3;

export async function captureEach<T>(items: Iterable<T>, capture: (item: T) => Promise<unknown>): Promise<CaptureRunResult> {
  const result: CaptureRunResult = { attempted: 0, failed: 0, unreachable: 0 };
  let unreachableInARow = 0;
  for (const item of items) {
    result.attempted++;
    try {
      await capture(item);
      unreachableInARow = 0;
    } catch (error) {
      if (error instanceof MemoryServiceError) { result.failed++; unreachableInARow = 0; continue; }
      result.unreachable++;
      if (++unreachableInARow >= MAX_UNREACHABLE_IN_A_ROW) break;
    }
  }
  return result;
}
