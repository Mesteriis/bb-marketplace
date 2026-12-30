export interface ClockPort {
  /** Миллисекунды Unix-эпохи. */
  now(): number;
}
