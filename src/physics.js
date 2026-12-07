// Simple vanilla-like player physics so the server (server-authoritative movement)
// accepts the bot's movement. Position here = FEET position.
const { Vec3 } = require('vec3')

const WIDTH = 0.6
const HEIGHT = 1.8
const GRAVITY = 0.08
const DRAG = 0.98
const JUMP_VEL = 0.42
const WALK = 0.2159 // blocks per tick (~4.3 b/s)
const SPRINT = 0.2806
const WATER_SPEED = 0.1

class Physics {
  constructor (world) {
    this.world = world
    this.vel = new Vec3(0, 0, 0)
    this.onGround = false
    this.inWater = false
    this.horizontalCollision = false
  }

  bbCollides (x, y, z) {
    const minX = Math.floor(x - WIDTH / 2 + 1e-4); const maxX = Math.floor(x + WIDTH / 2 - 1e-4)
    const minY = Math.floor(y + 1e-4); const maxY = Math.floor(y + HEIGHT - 1e-4)
    const minZ = Math.floor(z - WIDTH / 2 + 1e-4); const maxZ = Math.floor(z + WIDTH / 2 - 1e-4)
    for (let bx = minX; bx <= maxX; bx++) {
      for (let by = minY; by <= maxY; by++) {
        for (let bz = minZ; bz <= maxZ; bz++) {
          const b = this.world.getBlock({ x: bx, y: by, z: bz })
          if (b === null) return true // unloaded chunk acts as a wall (don't fall into the void)
          if (b.solid) return true
        }
      }
    }
    return false
  }

  // controls: { forward: bool, sprint: bool, jump: bool, yaw (deg) }
  step (pos, controls) {
    const feetBlock = this.world.getBlock({ x: pos.x, y: pos.y + 0.2, z: pos.z })
    this.inWater = !!(feetBlock && feetBlock.liquid)

    // Horizontal intent
    let hx = 0; let hz = 0
    const fwd = (controls.forward ? 1 : 0) - (controls.back ? 1 : 0)
    const str = (controls.left ? 1 : 0) - (controls.right ? 1 : 0)
    if (fwd || str) {
      const rad = controls.yaw * Math.PI / 180
      const len = Math.hypot(fwd, str)
      const speed = (this.inWater ? WATER_SPEED : (controls.sprint && fwd > 0 ? SPRINT : WALK)) * (controls.sneak ? 0.3 : 1)
      hx = (-Math.sin(rad) * fwd + Math.cos(rad) * str) / len * speed
      hz = (Math.cos(rad) * fwd + Math.sin(rad) * str) / len * speed
    }
    this.vel.x = hx
    this.vel.z = hz

    // Vertical
    if (this.inWater) {
      if (controls.jump) this.vel.y = 0.04 * 3
      else this.vel.y = Math.max(this.vel.y - 0.02, -0.15)
    } else {
      if (controls.jump && this.onGround) this.vel.y = JUMP_VEL
    }

    let { x, y, z } = pos
    // move Y
    let ny = y + this.vel.y
    this.onGround = false
    if (this.bbCollides(x, ny, z)) {
      if (this.vel.y < 0) {
        this.onGround = true
        ny = Math.floor(ny) + 1 // snap on top
        if (this.bbCollides(x, ny, z)) ny = y
      } else {
        ny = y
      }
      this.vel.y = 0
    }
    y = ny
    // move X
    this.horizontalCollision = false
    const nx = x + this.vel.x
    if (!this.bbCollides(nx, y, z)) x = nx; else { this.horizontalCollision = true; this.vel.x = 0 }
    const nz = z + this.vel.z
    if (!this.bbCollides(x, y, nz)) z = nz; else { this.horizontalCollision = true; this.vel.z = 0 }

    // ground check
    if (!this.onGround && this.bbCollides(x, y - 0.01, z)) this.onGround = this.vel.y <= 0

    if (!this.inWater) {
      this.vel.y = (this.vel.y - GRAVITY) * DRAG
      if (this.onGround && this.vel.y < 0) this.vel.y = 0
    }
    return new Vec3(x, y, z)
  }
}

Physics.WALK = WALK
module.exports = Physics
