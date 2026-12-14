/**
 * Parallel upload slots for one host. Every workspace on a host shares its slots, because they
 * all stream over the same connection and the daemon limits uploads per connection, not per
 * workspace.
 */
export class UploadSlots {
  private available: number;
  private waiters: Array<() => void> = [];

  constructor(limit: number) {
    this.available = limit;
  }

  tryAcquire(): boolean {
    if (this.available === 0) return false;
    this.available -= 1;
    return true;
  }

  /** Calls `wake` once, the next time a slot frees up. */
  waitForSlot(wake: () => void): void {
    this.waiters.push(wake);
  }

  /**
   * Wakes every waiting queue, oldest first. A woken queue that has nothing it may start yet
   * waits again, so waking only one could leave a free slot unused.
   */
  release(): void {
    this.available += 1;
    const waiters = this.waiters;
    this.waiters = [];
    for (const wake of waiters) wake();
  }
}

/** Uploads in parallel up to this many files per host, so many small files are not one round trip each. */
export const MAX_PARALLEL_UPLOADS_PER_HOST = 4;

const slotsByHost = new Map<string, UploadSlots>();

export function uploadSlotsForHost(serverId: string): UploadSlots {
  let slots = slotsByHost.get(serverId);
  if (!slots) {
    slots = new UploadSlots(MAX_PARALLEL_UPLOADS_PER_HOST);
    slotsByHost.set(serverId, slots);
  }
  return slots;
}
