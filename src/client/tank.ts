import * as T from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { COLORS } from '../shared/protocol.js'

const ink = 0x1b2132,
  tire = 0x242b3b,
  tread = 0x3c4659,
  grey = 0x637189,
  steel = 0x96a6b9
const white = 0xfffbee
const PI = Math.PI

// All boxes have the same corner tessellation. Reuse the rounded cube's indexed
// normals and stretch only the flat spans, keeping the bevels circular.
const cube = mergeVertices(new RoundedBoxGeometry(1, 1, 1, 2, 0.1).deleteAttribute('uv'))

function roundedBox(a: number, b: number, c: number, radius: number) {
  const r = Math.min(radius, a / 2, b / 2, c / 2)
  const geometry = new T.BufferGeometry().copy(cube)
  const { position, normal } = geometry.attributes
  for (let i = 0; i < position.count; i++) {
    position.setXYZ(
      i,
      Math.sign(position.getX(i)) * (a / 2 - r) + normal.getX(i) * r,
      Math.sign(position.getY(i)) * (b / 2 - r) + normal.getY(i) * r,
      Math.sign(position.getZ(i)) * (c / 2 - r) + normal.getZ(i) * r,
    )
  }
  return geometry
}

// Each parent moves as one rigid assembly. Bake only its direct mesh children,
// keeping the independently animated turret and aerial in their own spaces.
function batchParts(parent: T.Group) {
  const byMaterial = new Map<T.Material, T.Mesh[]>()
  for (const part of parent.children) {
    if (!(part instanceof T.Mesh) || part instanceof T.InstancedMesh) continue
    if (!byMaterial.has(part.material)) byMaterial.set(part.material, [])
    byMaterial.get(part.material)!.push(part)
  }
  for (const [material, parts] of byMaterial) {
    for (const part of parts) part.updateMatrix()
    if (parts.length === 1) {
      parts[0].matrixAutoUpdate = false
      continue
    }
    const shapes = parts.map((part) => new T.BufferGeometry().copy(part.geometry).applyMatrix4(part.matrix))
    const combined = new T.Mesh(mergeGeometries(shapes)!, material)
    combined.castShadow = parts[0].castShadow
    combined.receiveShadow = true
    combined.matrixAutoUpdate = false
    parent.remove(...parts)
    parent.add(combined)
  }
}

function buildTank(model: number) {
  const group = new T.Group()
  const turret = new T.Group()
  group.add(turret)
  const paint = new T.MeshStandardMaterial({ roughness: 0.43, metalness: 0.1 })
  const shade = new T.MeshStandardMaterial({ roughness: 0.48 })
  const paintGlow = new T.MeshStandardMaterial({ roughness: 0.43 })
  const headlight = new T.MeshBasicMaterial({ color: 0xfff7c5 })
  const bulb = new T.MeshBasicMaterial({ color: 0xfffef8 })
  const emblem = new T.MeshBasicMaterial({ color: white })
  const muzzle = new T.MeshBasicMaterial({ color: 0x0d111e })
  const materials = new Map<number, T.MeshStandardMaterial>()
  const boxes = new Map<string, T.BufferGeometry>()
  type Finish = number | T.Material
  function material(color: Finish) {
    if (typeof color !== 'number') return color
    if (!materials.has(color)) {
      materials.set(
        color,
        new T.MeshStandardMaterial({ color, roughness: 0.52, metalness: color === white ? 0 : 0.18 }),
      )
    }
    return materials.get(color)!
  }
  function mesh(g: T.BufferGeometry, color: Finish, x: number, y: number, z: number, parent = group) {
    const o = new T.Mesh(g.deleteAttribute('uv'), material(color))
    o.position.set(x, y, z)
    o.castShadow = true
    o.receiveShadow = true
    parent.add(o)
    return o
  }
  function box(
    x: number,
    y: number,
    z: number,
    a: number,
    b: number,
    c: number,
    r: number,
    material: Finish,
    parent = group,
  ) {
    const key = [a, b, c, r].join()
    if (!boxes.has(key)) boxes.set(key, roundedBox(a, b, c, r))
    return mesh(boxes.get(key)!, material, x, y, z, parent)
  }
  function cylinder(
    x: number,
    y: number,
    z: number,
    r: number,
    h: number,
    m: Finish,
    axis: 'x' | 'y' | 'z',
    parent = group,
    top = r,
  ) {
    const o = mesh(new T.CylinderGeometry(top, r, h, 32), m, x, y, z, parent)
    if (axis === 'z') o.rotation.x = PI / 2
    if (axis === 'x') o.rotation.z = -PI / 2
    return o
  }
  const large = model === 2,
    slim = model === 1
  const span = large ? 1.5 : slim ? 1.24 : 1.38
  const trackY = 0.61,
    width = large ? 0.91 : 0.76
  const radius = 0.51
  const perimeter = 4 * span + 2 * PI * radius
  // Individual track links follow the two straight runs and the curved end sprockets.
  const count = Math.round(perimeter / 0.32)
  const links = new T.InstancedMesh(roundedBox(0.3, 0.16, width, 0.036), material(tire), count * 2)
  const pads = new T.InstancedMesh(roundedBox(0.19, 0.064, width + 0.012, 0.024), material(tread), count * 2)
  for (const part of [links, pads]) {
    part.castShadow = part.receiveShadow = true
    part.matrixAutoUpdate = false
    group.add(part)
  }
  const transform = new T.Matrix4()
  let link = 0
  for (const sign of [-1, 1]) {
    const z = sign * 1.06
    box(0, trackY, z, 2 * span + 1, 0.99, width - 0.06, 0.37, ink)
    for (let i = 0; i < count; i++) {
      const t = (i / count) * perimeter
      let x, y, a
      if (t < 2 * span) {
        x = t - span
        y = radius
        a = 0
      } else if (t < 2 * span + PI * radius) {
        a = -(t - 2 * span) / radius
        x = span - radius * Math.sin(a)
        y = radius * Math.cos(a)
      } else if (t < 4 * span + PI * radius) {
        a = PI
        x = 3 * span + PI * radius - t
        y = -radius
      } else {
        a = PI - (t - 4 * span - PI * radius) / radius
        x = -span - radius * Math.sin(a)
        y = radius * Math.cos(a)
      }
      transform.makeRotationZ(a).setPosition(x, trackY + y, z)
      links.setMatrixAt(link, transform)
      transform.setPosition(x - 0.082 * Math.sin(a), trackY + y + 0.082 * Math.cos(a), z)
      pads.setMatrixAt(link, transform)
      link++
    }
    const n = large ? 5 : 4
    for (let i = 0; i < n; i++) {
      const x = -span + (2 * span * i) / (n - 1)
      const r = Math.min(0.454, span / (n - 1))
      const face = z + sign * width * 0.46
      cylinder(x, trackY, face, r, 0.105, ink, 'z')
      cylinder(x, trackY, face + sign * 0.065, r * 0.82, 0.065, grey, 'z')
      cylinder(x, trackY, face + sign * 0.103, r * 0.65, 0.053, tread, 'z')
      cylinder(x, trackY, face + sign * 0.14, r * 0.4, 0.075, i === 0 || i === n - 1 ? shade : grey, 'z')
      cylinder(x, trackY, face + sign * 0.185, r * 0.2, 0.038, steel, 'z')
    }
    // Fender, hinge plates and bright edge trim
    box(0, 1.24, z, 2 * span + 1.12, 0.17, width + 0.15, 0.079, ink)
    box(0, 1.355, z, 2 * span + 1.15, 0.22, width + 0.16, 0.082, paint)
    for (const dir of [-1, 1]) {
      const hinge = (span + 0.39) * dir
      box(hinge, 1.39, z + sign * width * 0.31, 0.18, 0.204, 0.44, 0.038, shade)
      cylinder(hinge, 1.37, z + sign * (width * 0.54 + 0.02), 0.047, 0.05, steel, 'z')
    }
    box(-0.25, 1.373, z + sign * (width * 0.5 + 0.075), 0.91, 0.17, 0.047, 0.009, white)
    for (let i = 0; i < 3; i++)
      box(
        -0.49 + 0.25 * i,
        1.373,
        z + sign * (width * 0.5 + 0.105),
        0.13,
        0.19,
        0.024,
        0.008,
        paint,
      ).rotation.z = -0.47
  }
  links.instanceMatrix.needsUpdate = pads.instanceMatrix.needsUpdate = true
  box(0.02, 0.91, 0, span * 2 + 1, 0.88, 1.92, 0.19, shade)
  box(-0.04, 1.33, 0, span * 2 + 0.94, 0.61, 2.36, 0.19, paint)
  box(span + 0.486, 1.09, 0, 0.1, 0.32, 1.01, 0.05, ink)
  for (let i = -3; i <= 3; i++) box(span + 0.545, 1.09, 0.115 * i, 0.03, 0.247, 0.044, 0.014, tread)
  for (const s of [-1, 1]) {
    box(span + 0.42, 1.45, 0.827 * s, 0.23, 0.34, 0.45, 0.09, ink)
    box(span + 0.54, 1.45, 0.827 * s, 0.08, 0.232, 0.322, 0.066, headlight)
    box(span + 0.59, 1.435, 0.827 * s, 0.014, 0.13, 0.276, 0.005, bulb)
    box(-span - 0.52, 1.33, s * 1.04, 0.07, 0.11, 0.33, 0.03, 0xff4215)
    for (let i = 0; i < 5; i++) box(-span - 0.24 + 0.12 * i, 1.635, 0.47 * s, 0.07, 0.024, 0.51, 0.01, ink)
    box(span + 0.04, 1.645, 0.66 * s, 0.38, 0.068, 0.23, 0.032, shade)
  }
  const tx = slim ? -0.23 : -0.135
  cylinder(tx, 1.662, 0, 1.05, 0.198, ink, 'y')
  cylinder(tx, 1.74, 0, 1.06, 0.096, shade, 'y')
  turret.position.set(tx, 1.77, 0)
  const h = large ? 1.15 : slim ? 0.76 : 1.04
  const w = large ? 2.2 : slim ? 1.68 : 1.96
  const len = large ? 2.33 : slim ? 1.95 : 2.18
  box(0, h / 2, 0, len, h, w, slim ? 0.2 : 0.29, paint, turret)
  box(0, 0.095, 0, len - 0.06, 0.17, w - 0.025, 0.075, shade, turret)
  for (const s of [-1, 1]) {
    const star = new T.Shape()
    for (let i = 0; i < 10; i++) {
      const a = (i * PI) / 5,
        r = (i % 2 ? 0.152 : 0.34) * h
      if (i === 0) star.moveTo(0, r)
      else star.lineTo(Math.sin(a) * r, Math.cos(a) * r)
    }
    const decal = mesh(new T.ShapeGeometry(star), emblem, 0.105, h * 0.53, s * (w / 2 + 0.003), turret)
    if (s < 0) decal.rotation.y = PI
    decal.castShadow = false
    for (let i = 0; i < 2; i++) {
      box(
        -len * 0.355 + i * 0.185,
        h * 0.53,
        s * (w * 0.5),
        0.105,
        h * 0.525,
        0.032,
        0.011,
        white,
        turret,
      ).rotation.z = -0.18
    }
    if (large) {
      for (let i = 0; i < 3; i++) box(-0.69 + i * 0.29, 0.34, s * 1.13, 0.21, 0.35, 0.16, 0.04, shade, turret)
    }
  }
  // Hinged hatch, periscope, whip aerial with red marker
  cylinder(-0.28, h, 0, 0.565, 0.13, ink, 'y', turret)
  cylinder(-0.28, h + 0.085, 0, 0.53, 0.14, paintGlow, 'y', turret)
  box(-0.395, h + 0.206, 0, 0.126, 0.144, 0.441, 0.045, shade, turret)
  box(0.34, h + 0.04, -0.437, 0.355, 0.255, 0.397, 0.069, shade, turret)
  box(0.509, h + 0.05, -0.437, 0.033, 0.125, 0.322, 0.016, ink, turret)
  box(0.531, h + 0.054, -0.437, 0.011, 0.078, 0.245, 0.006, 0x6ed8fa, turret)
  cylinder(-0.815, h - 0.008, 0.457, 0.127, 0.278, ink, 'y', turret)
  cylinder(-0.815, h + 0.117, 0.457, 0.091, 0.109, grey, 'y', turret)
  const aerial = new T.Group()
  turret.add(aerial)
  aerial.position.set(-0.815, h + 0.12, 0.457)
  cylinder(0, 0.58, 0, 0.034, 1.16, ink, 'y', aerial, 0.023)
  mesh(new T.SphereGeometry(0.071), 0xec413e, 0, 1.17, 0, aerial)
  const barrel = new T.Group()
  barrel.position.set(len / 2 - 0.06, 0.545 * h, 0)
  const size = slim ? 0.215 : large ? 0.228 : 0.314
  const reach = slim ? 2.1 : large ? 1.38 : 1.49
  for (const z of large ? [-0.43, 0.43] : [0]) {
    cylinder(0.018, 0, z, size * 1.41, 0.39, shade, 'x', barrel)
    cylinder(0.16, 0, z, size * 1.286, 0.185, ink, 'x', barrel)
    cylinder(reach / 2 + 0.11, 0, z, size * 0.846, reach, tread, 'x', barrel)
    cylinder(0.39, 0, z, size, 0.296, grey, 'x', barrel)
    cylinder(reach - 0.225, 0, z, size * 0.89, 0.107, steel, 'x', barrel)
    cylinder(reach + 0.099, 0, z, size * 1.252, 0.54, ink, 'x', barrel)
    cylinder(reach + 0.09, 0, z, size * 1.29, 0.362, slim ? paint : tread, 'x', barrel)
    cylinder(reach + 0.377, 0, z, size * 1.178, 0.047, grey, 'x', barrel)
    cylinder(reach + 0.405, 0, z, size * 0.879, 0.032, 0x0a0d18, 'x', barrel)
    cylinder(reach + 0.425, 0, z, size * 0.643, 0.02, muzzle, 'x', barrel)
  }
  barrel.updateMatrix()
  for (const part of [...barrel.children]) {
    part.applyMatrix4(barrel.matrix)
    turret.add(part)
  }
  batchParts(group)
  batchParts(turret)
  batchParts(aerial)
  const colorize = (color: number) => {
    paint.color.set(COLORS[color])
    if (color === 1) paint.color.set(0xf63232)
    if (color === 0) paint.color.set(0xffb112)
    shade.color.copy(paint.color).multiplyScalar(0.61)
    paintGlow.color.copy(paint.color).multiplyScalar(1.05)
  }
  return { group, turret, aerial, colorize }
}

function disposeGroup(group: T.Object3D) {
  const resources = new Set<T.BufferGeometry | T.Material>()
  group.traverse((o) => {
    if (o instanceof T.InstancedMesh) o.dispose()
    if (o instanceof T.Mesh) {
      resources.add(o.geometry)
      resources.add(o.material)
    }
  })
  for (const resource of resources) resource.dispose()
}

export function garage(canvas: HTMLCanvasElement) {
  const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFShadowMap
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera(-3.36, 3.36, 2.52, -2.52, 0.1, 80)
  camera.position.set(7.5, 5.7, 10)
  camera.lookAt(0, 1.74, 0)
  const key = new T.DirectionalLight(0xfff4dd, 2.24)
  key.position.set(3, 8, 5)
  key.castShadow = true
  key.shadow.mapSize.set(1024, 1024)
  Object.assign(key.shadow.camera, { left: -4, right: 4, bottom: -4, top: 4 })
  key.shadow.normalBias = 0.018
  key.shadow.bias = -0.00025
  key.shadow.radius = 3
  const edge = new T.DirectionalLight(0xfff3d6, 2.05)
  edge.position.set(-6.5, 5, -3)
  scene.add(key, edge, new T.HemisphereLight(0xfffcff, 0xfcd1c1, 1.59))
  const floor = new T.Mesh(
    new T.PlaneGeometry(20, 20),
    new T.ShadowMaterial({ opacity: 0.27, color: 0x532712 }),
  )
  floor.rotation.x = -PI / 2
  floor.position.y = -0.028
  floor.receiveShadow = true
  scene.add(floor)
  let model = -1
  let tank: ReturnType<typeof buildTank>
  let spin = 0,
    yaw = 0,
    startX = 0,
    startY = 0,
    from = 0,
    moved = false,
    drag = false,
    last = 0,
    raf = 0
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
  let dirty = true
  const invalidate = () => {
    dirty = true
  }
  canvas.addEventListener('webglcontextrestored', invalidate)
  const resize = new ResizeObserver(() => {
    if (canvas.clientWidth > 0) renderer.setSize(canvas.clientWidth, canvas.clientHeight, false)
    invalidate()
  })
  resize.observe(canvas)
  canvas.onpointerdown = (e) => {
    startX = from = e.clientX
    startY = e.clientY
    drag = true
    moved = false
    canvas.setPointerCapture(e.pointerId)
  }
  canvas.onpointermove = (e) => {
    if (!drag) return
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > 2) moved = true
    yaw += (e.clientX - from) * 0.011
    from = e.clientX
  }
  canvas.onlostpointercapture = () => {
    drag = false
    if (!moved && !calm) spin = PI * 2
  }
  function draw(ms: number) {
    raf = requestAnimationFrame(draw)
    if (!tank || document.hidden || ms - last < (drag || spin > 0.005 || Math.abs(yaw) > 0.005 ? 14 : 33))
      return
    const dt = Math.min(64, ms - last)
    last = ms
    if (!drag) yaw *= Math.exp(-dt / 375)
    spin *= Math.exp(-dt / 227)
    // With reduced motion there is no idle animation or shadow change.
    if (calm && !dirty && Math.abs(yaw - tank.group.rotation.y) < 1e-7) return
    dirty = false
    const t = calm ? 0 : ms / 1000
    tank.group.rotation.y = yaw + spin
    tank.turret.position.y = 1.77 + Math.sin(t * 2) * 0.014
    tank.aerial.rotation.z = 0.23 + 0.036 * Math.sin(t * 3)
    renderer.render(scene, camera)
  }
  raf = requestAnimationFrame(draw)
  return {
    set(next: number, color: number) {
      if (next !== model) {
        if (tank) {
          scene.remove(tank.group)
          disposeGroup(tank.group)
          if (!calm) spin = 0.77
        }
        model = next
        tank = buildTank(model)
        scene.add(tank.group)
      }
      tank.colorize(color)
      invalidate()
    },
    destroy() {
      cancelAnimationFrame(raf)
      resize.disconnect()
      canvas.removeEventListener('webglcontextrestored', invalidate)
      disposeGroup(scene)
      key.shadow.dispose()
      renderer.dispose()
      canvas.onpointerdown = canvas.onpointermove = canvas.onlostpointercapture = null
    },
  }
}
