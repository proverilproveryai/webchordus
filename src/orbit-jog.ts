// Angles in radians, velocities in radians per second. No transport or audio state.
export class OrbitJog {
  pointer: number | null = null;
  angle = 0;
  follower = 0;
  inner = 0;
  time = 0;
  private previous: number | null = null;
  private stamp = 0;
  private velocity = 0;
  private drive = 1;

  grab(id: number, x: number, y: number, now: number) {
    if (this.pointer !== null) return;
    this.pointer = id;
    this.previous = this.direction(x, y);
    this.stamp = now;
    this.velocity = this.drive = 0;
  }

  private direction(x: number, y: number) {
    // At the spindle the pointer has no useful direction. Re-anchor on exit.
    return x*x + y*y < 18*18 ? null : Math.atan2(y, x);
  }

  move(id: number, x: number, y: number, now: number) {
    if (id !== this.pointer) return;
    const direction = this.direction(x, y);
    if (direction === null || this.previous === null) {
      this.velocity = 0;
    } else {
      const diff = direction - this.previous;
      const delta = Math.atan2(Math.sin(diff), Math.cos(diff));
      this.angle += delta;
      const dt = Math.max(4, now - this.stamp);
      const speed = Math.max(-18, Math.min(18, delta * 1000 / dt));
      if (dt > 100 || speed * this.velocity < 0) this.velocity = 0;
      this.velocity += (speed - this.velocity) * (1 - Math.exp(-dt / 24));
    }
    this.previous = direction;
    this.stamp = now;
  }

  release(id: number, now: number, cancel = false) {
    if (id !== this.pointer) return;
    this.pointer = null;
    if (cancel || now - this.stamp > 90) this.velocity = 0;
  }

  advance(dt: number) {
    if (this.pointer === null) {
      const damping = Math.exp(-dt / .38);
      this.angle += this.velocity * .38 * (1 - damping);
      this.velocity *= damping;
      this.drive += (1 - this.drive) * (1 - Math.exp(-dt / .45));
      this.time += dt * this.drive;
    }
    this.follower += (this.angle * .74 - this.follower) * (1 - Math.exp(-dt / .09));
    this.inner += (this.angle * .47 - this.inner) * (1 - Math.exp(-dt / .18));
  }
}
