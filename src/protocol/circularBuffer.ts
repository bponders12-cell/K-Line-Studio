/**
 * Fixed-capacity Circular Ring Buffer for high-frequency K-Line frame capture (>= 100 fps).
 * Prevents heap churn and tracks dropped frames when producer outpaces consumer capacity.
 */
export class CircularBuffer<T> {
  private readonly buffer: (T | undefined)[];
  private head = 0; // Next write index
  private count = 0;
  private totalWritten = 0;
  private overflowCount = 0;

  constructor(public readonly capacity: number) {
    if (capacity <= 0 || !Number.isInteger(capacity)) {
      throw new Error('CircularBuffer capacity must be a positive integer.');
    }
    this.buffer = new Array<T | undefined>(capacity);
  }

  /**
   * Append an item in O(1) time. If full, overwrites the oldest slot and increments overflowCount.
   */
  push(item: T): void {
    if (this.count === this.capacity) {
      this.overflowCount += 1;
    } else {
      this.count += 1;
    }
    this.buffer[this.head] = item;
    this.head = (this.head + 1) % this.capacity;
    this.totalWritten += 1;
  }

  /**
   * Return items in chronological order (oldest -> newest), or newest-first if reverse = true.
   */
  toArray(reverse = false): T[] {
    if (this.count === 0) return [];
    const result = new Array<T>(this.count);
    const start = (this.head - this.count + this.capacity) % this.capacity;

    for (let i = 0; i < this.count; i++) {
      const idx = (start + i) % this.capacity;
      const value = this.buffer[idx];
      if (value !== undefined) {
        result[reverse ? this.count - 1 - i : i] = value;
      }
    }
    return result;
  }

  clear(): void {
    this.buffer.fill(undefined);
    this.head = 0;
    this.count = 0;
    this.totalWritten = 0;
    this.overflowCount = 0;
  }

  get size(): number {
    return this.count;
  }

  get totalProcessed(): number {
    return this.totalWritten;
  }

  get overflows(): number {
    return this.overflowCount;
  }

  get utilizationPercent(): number {
    return Math.round((this.count / this.capacity) * 100);
  }
}
