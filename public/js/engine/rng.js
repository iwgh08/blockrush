// 시드 기반 난수 (Park-Miller). 같은 시드 → 모든 사람에게 같은 블록 순서.
export class RNG {
  constructor(seed) {
    this.t = Math.floor(seed) % 2147483647;
    if (this.t <= 0) this.t += 2147483646;
  }

  next() {
    this.t = (16807 * this.t) % 2147483647;
    return this.t;
  }

  nextFloat() {
    return (this.next() - 1) / 2147483646;
  }

  shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.nextFloat() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
}

export const BAG = ['Z', 'L', 'O', 'S', 'I', 'J', 'T'];
