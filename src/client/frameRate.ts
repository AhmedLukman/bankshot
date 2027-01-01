// One interval per pair of consecutive arena draws, independent of server ticks.
export class FrameRate {
  private start?: number
  private intervals = 0

  reset() {
    this.start = undefined
    this.intervals = 0
  }

  sample(time: number) {
    if (this.start === undefined) {
      this.start = time
      return
    }
    this.intervals++
    const elapsed = time - this.start
    if (elapsed < 1000) return
    const fps = Math.round((this.intervals * 1000) / elapsed)
    this.start = time
    this.intervals = 0
    return fps
  }
}
