import { COLORS, HEIGHT, SHOT_RADIUS, WIDTH } from '../shared/protocol.js'
import type { Frame, Member, Pickup, Room, Shot, Tank, Theme, Vec, Wall } from '../shared/protocol.js'
import { labelDirection, pointerOffset, shotColors, shotKind, type ShotKind } from './markers.js'
import { visibleShot } from './prediction.js'

type Context = CanvasRenderingContext2D
type Paint = string | CanvasGradient
const TAU = 2 * Math.PI
const ink = '#071a32'
const powerColor = { speed: '#68f855', spread: '#ff9132', shield: '#28dfff' }
const beast: Member = {
  id: 'beast',
  name: 'Beast',
  bot: true,
  boss: true,
  team: 1,
  model: 2,
  color: 4,
  connected: true,
  score: 0,
}

function finish(c: Context, fill: Paint, stroke?: string, width = 1.7) {
  if (stroke) {
    c.lineWidth = width
    c.strokeStyle = stroke
    c.stroke()
  }
  c.fillStyle = fill
  c.fill()
}

function box(
  c: Context,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: Paint,
  stroke?: string,
  width?: number,
) {
  c.beginPath()
  c.roundRect(x, y, w, h, r)
  finish(c, fill, stroke, width)
}

function dot(c: Context, x: number, y: number, r: number, fill: Paint, stroke?: string, width?: number) {
  c.beginPath()
  c.arc(x, y, r, 0, TAU)
  finish(c, fill, stroke, width)
}

function polygon(c: Context, fill: Paint, points: number[], stroke?: string, width?: number) {
  c.beginPath()
  for (let i = 0; i < points.length; i += 2) c.lineTo(points[i]!, points[i + 1]!)
  c.closePath()
  finish(c, fill, stroke, width)
}

function star(c: Context, x: number, y: number, r: number, fill: string, n = 5, ratio = 0.5, stroke?: string) {
  c.beginPath()
  for (let i = 0; i < n * 2; i++) {
    const a = (i * Math.PI) / n,
      d = i % 2 ? r * ratio : r
    c.lineTo(x + Math.sin(a) * d, y - Math.cos(a) * d)
  }
  c.closePath()
  finish(c, fill, stroke)
}

function glow(c: Context, x: number, y: number, r: number, color: string) {
  const g = c.createRadialGradient(x, y, 0, x, y, r)
  g.addColorStop(0, color)
  g.addColorStop(1, color.slice(0, 7) + '00')
  dot(c, x, y, r, g)
}

const environments = {
  canyon: {
    ground: '#e29a58',
    rim: '#a1533b',
    shade: '#662b21',
    light: '#ffe7b3',
    accent: '#ff9635',
    stone: '#ffce83',
    edge: '#cc7945',
    face: '#9e482c',
    cap: '#fff0ad',
    seam: '#974726',
    trim: '#57312a',
  },
  frost: {
    ground: '#4984a1',
    rim: '#204260',
    shade: '#142f53',
    light: '#acddff',
    accent: '#5defff',
    stone: '#c1e5f2',
    edge: '#78b4d0',
    face: '#4f829f',
    cap: '#f1feff',
    seam: '#4c7a95',
    trim: '#102943',
  },
  jungle: {
    ground: '#55a473',
    rim: '#20554d',
    shade: '#0b432c',
    light: '#b4fda8',
    accent: '#9cff65',
    stone: '#ced2a3',
    edge: '#9eac79',
    face: '#617554',
    cap: '#f7f2c1',
    seam: '#6a8452',
    trim: '#16302b',
  },
}

function detail(c: Context, theme: Theme, random: () => number) {
  if (theme === 'canyon') {
    for (let i = 0; i < 3; i++) {
      c.translate(2 + random() * 8, random() * 10 - 6)
      const r = 2 + random() * 5
      polygon(c, '#43202c45', [-r, 0, 0, -r, r, 0, r * 0.5, r * 0.6, -r * 0.7, r * 0.6])
      polygon(c, '#ffd88b85', [-r, 0, 0, -r, r, 0])
    }
  } else if (theme === 'frost') {
    polygon(c, '#d2faff24', [-26, 12, 0, -2, 14, -4, 5, -23, 31, -2, 14, -2, 6, 4, 14, 19, 1, 6, -11, 10])
    polygon(c, '#d2faff19', [-3, 15, 3, 7, 16, 23])
  } else {
    for (let i = 0; i < 5; i++) {
      c.rotate(1.25 + 0.3 * random())
      const r = random() * 10 + 8
      polygon(c, '#123f2c51', [0, 0, r * 0.3, -5, r, 0, r * 0.3, 5])
      polygon(c, '#a4d85561', [0, -1, r * 0.3, -6, r, -1])
    }
  }
}

function weather(c: Context, theme: Theme, time: number) {
  c.fillStyle = theme === 'frost' ? '#e5feff70' : theme === 'canyon' ? '#ffeab757' : '#cdff8269'
  for (let i = 1; i <= 34; i++) {
    const x = (i * 173 + time * 0.016 + Math.sin(time / 900 + i) * 13) % WIDTH
    const y = (i * 67 + time * (0.014 + (i % 4) * 0.003)) % HEIGHT
    if (theme === 'frost') dot(c, x, y, 1.1 + (i % 2), c.fillStyle)
    else if (theme === 'canyon') c.fillRect(x, y, 6 + (i % 6), 1.2)
    else if (i % 2) polygon(c, c.fillStyle, [x, y, x + 4, y - 4, x + 3, y])
  }
}

function floor(c: Context, theme: Theme) {
  const p = environments[theme]
  const g = c.createRadialGradient(520, 250, 60, 600, 360, 735)
  g.addColorStop(0, p.ground)
  g.addColorStop(1, p.rim)
  c.fillStyle = g
  c.fillRect(0, 0, WIDTH, HEIGHT)

  // Use a repeatable pattern so details don't shift during resizing.
  let seed = 39
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let x = 0; x < WIDTH; x += 100) {
    for (let y = 0; y < HEIGHT; y += 90) {
      c.save()
      c.translate(x, y)
      box(c, 0, 1, 100, 90, 6, p.light + '12', p.shade + '45', 2)
      box(c, 0, 2, 100, 89, 6, random() > 0.45 ? p.shade + '05' : p.shade + '19')
      if (random() < 0.26) {
        c.save()
        c.translate(20 + 60 * random(), 15 + 60 * random())
        detail(c, theme, random)
        c.restore()
      }
      for (let i = 0; i < 14; i++) {
        const a = random() * 95,
          b = random() * 89
        polygon(c, i % 3 ? p.shade + '1a' : p.light + '29', [
          a,
          b,
          a + 1.5,
          b + 1,
          a + 12 * random(),
          b - 6 * random(),
        ])
      }
      c.restore()
    }
  }

  c.save()
  c.translate(WIDTH / 2, HEIGHT / 2)
  c.fillStyle = c.strokeStyle = p.light + '28'
  c.lineWidth = 9
  c.beginPath()
  c.arc(0, 0, 73, 0, TAU)
  c.stroke()
  star(c, 0, 4, 57, c.fillStyle)
  for (const side of [-1, 1]) {
    c.save()
    c.scale(side, 1)
    for (let i = 0; i < 3; i++) {
      const length = 173 - 23 * i
      polygon(c, p.light + '28', [86, -32, length, -32, length - 17, -16, 86, -16])
      c.translate(0, 24)
    }
    c.restore()
  }
  c.restore()

  for (let x = 95; x < 1900; x += 532) {
    for (const offset of [0, 120, 152]) {
      const b = x + offset,
        w = offset ? 21 : 104
      polygon(c, p.light + '11', [b, 0, b + w, 0, b + w - 560, HEIGHT, b - 560, HEIGHT])
    }
  }
}

function perimeter(c: Context, length: number, theme: Theme) {
  const p = environments[theme]
  box(c, 0, 0, length, 13, 0, p.trim)
  box(c, 0, 1, length, 9, 0, p.face)
  for (let x = 20; x < length - 65; x += 93) {
    box(c, x, 1, 82, 9, 2, p.seam, p.trim)
    box(c, x, 1, 82, 2, 1, p.stone)
    if (x < 25 || x > length - 155) {
      for (let j = x + 4; j <= x + 64; j += 15) {
        polygon(c, theme === 'canyon' ? '#ffd563' : p.accent, [j, 2, j + 9, 2, j + 14, 10, j + 5, 10])
      }
    } else {
      box(c, x + 1, 2, 80, 5, 2, p.edge)
      if (x % 2) {
        box(c, x + 19, 2, 43, 5, 1, ink)
        box(c, x + 21, 3, 39, 3, 1, p.cap)
        glow(c, x + 40, 4, 28, p.accent + '97')
      }
    }
  }
}

function scenery(ctx: Context, walls: Wall[], scale: number, theme: Theme) {
  const p = environments[theme]
  const canvas = ctx.canvas.ownerDocument.createElement('canvas')
  canvas.width = WIDTH * scale
  canvas.height = HEIGHT * scale
  const c = canvas.getContext('2d', { alpha: false })!
  c.scale(scale, scale)
  floor(c, theme)

  // Paint the footprint of the whole maze at each depth, hiding seams at junctions.
  const maze = new Path2D()
  for (const w of walls) maze.roundRect(w.x, w.y, w.w, w.h, 2.5)
  c.save()
  c.shadowColor = p.trim + 'aa'
  c.shadowBlur = 9 * scale
  c.shadowOffsetY = 7 * scale
  c.fillStyle = ink
  c.fill(maze)
  c.restore()
  for (const [offset, color] of [
    [4, p.trim],
    [2, p.face],
    [0, p.edge],
  ] as const) {
    c.save()
    c.translate(0, offset)
    c.lineWidth = 3
    c.strokeStyle = p.trim
    c.stroke(maze)
    c.fillStyle = color
    c.fill(maze)
    c.restore()
  }
  for (const { x, y, w, h } of walls) {
    if (w === WIDTH || h === HEIGHT) continue
    c.save()
    const vertical = h > w
    const length = Math.max(w, h)
    c.translate(vertical ? x + w : x, y)
    if (vertical) c.rotate(Math.PI / 2)
    box(c, 0, 0, length, 11, 2, p.edge)
    box(c, 0, 0, length, 9, 2, p.stone)
    box(c, 1, 0, length - 2, 2.5, 1, p.cap)
    for (let j = 6; j < length; j += vertical ? 90 : 100) {
      box(c, j - 4, 0, 8, 11, 1, p.face)
      box(c, j - 3, 0.5, 6, 8, 1, p.edge)
      dot(c, j, 5.5, 1.55, p.trim)
      dot(c, j, 4.8, 0.9, p.cap)
      if (j + 40 >= length) continue
      if (theme === 'frost') {
        polygon(c, '#ffffff9e', [j + 11, 0, j + 25, 0, j + 20, 7, j + 13, 4, j + 8, 4])
        polygon(c, '#3392c15c', [j + 48, 10, j + 60, 0, j + 58, 6, j + 77, 9])
      } else if (theme === 'jungle') {
        polygon(c, '#4c9a44', [j + 8, 0, j + 35, 0, j + 30, 5, j + 25, 4, j + 22, 9, j + 9, 5])
        box(c, j + 9, 0, 24, 2.5, 1, '#abdb4c')
        polygon(c, p.face, [j + 50, 0, j + 55, 5, j + 49, 11, j + 52, 6])
      } else {
        polygon(c, p.edge, [j + 12, 9, j + 19, 3, j + 27, 9])
        box(c, j + 55, 4, 18, 2, 1, p.accent)
        box(c, j + 48, 4, 4, 2, 1, p.accent)
      }
    }
    c.restore()
  }
  for (let i = 0; i < 4; i++) {
    const length = i % 2 === 0 ? WIDTH : HEIGHT
    perimeter(c, length, theme)
    c.translate(length, 0)
    c.rotate(Math.PI / 2)
  }
  return canvas
}

function pickup(c: Context, item: Pickup, time: number) {
  const color = powerColor[item.kind]
  const t = time * 0.004 + item.id
  c.save()
  c.translate(item.x, item.y)
  dot(c, 0, 4, 14, '#041d355c')
  glow(c, 0, 0, 32 + 4 * Math.sin(t), color)
  c.translate(0, Math.sin(t) * 2)
  c.rotate(Math.PI / 4)
  box(c, -12, -12, 25, 25, 6, ink, ink, 3)
  box(c, -13, -13, 24, 24, 5, color, ink, 3)
  box(c, -11, -11, 20, 20, 4, '#00103134', '#ffffff7a')
  c.rotate(-Math.PI / 4)
  if (item.kind === 'speed') {
    polygon(c, '#fff', [-1, -10, 7, -10, 1, -1, 7, -1, -5, 11, -2, 2, -8, 2], ink, 2.4)
  } else if (item.kind === 'shield') {
    polygon(c, '#fff', [0, -9, 8, -6, 7, 2, 4, 6, 0, 9, -4, 6, -7, 2, -8, -6], ink, 2.4)
    polygon(c, color, [0, -6, 5, -4, 4, 2, 0, 6])
  } else {
    for (const side of [-1, 1, 0]) {
      c.save()
      c.translate(4 * side, 6)
      c.rotate(0.5 * side)
      box(c, -1.9, side ? -10 : -16, 3.8, side ? 10 : 13, 2, '#fff', ink, 2.5)
      c.restore()
    }
  }
  star(c, 9, -11, 4 + Math.sin(t * 2) * 2, '#fff', 4, 0.23)
  c.restore()
}

function beastTurret(c: Context, time: number) {
  const pulse = Math.sin(time / 145)
  const trim = '#bf65ff'
  const shell = '#281443'
  polygon(c, shell, [-13, -6, -7, -13, 5, -13, 13, -7, 13, 7, 5, 13, -7, 13, -13, 6], ink, 3)
  for (const side of [-1, 1]) {
    c.save()
    c.scale(1, side)
    // Swept horns and shoulder spikes frame the two forward-facing eyes.
    for (const x of [-10, 1, 12]) {
      polygon(c, trim, [x - 4, 12, x - 6, 20, x + 3, 12], ink, 2.5)
      polygon(c, '#ffceff', [x - 4, 12, x - 6, 20, x - 2, 12])
    }
    polygon(c, '#fff6d7', [-4, 8, -13, 9, -19, 16, -10, 14, 0, 10], ink, 3)
    polygon(c, '#b790de', [-4, 8, -13, 9, -19, 16, -10, 12])
    polygon(c, trim, [-9, 6, -7, 1, 4, 0, -2, 10, -7, 11])
    polygon(c, '#ffe3ff', [-7, 2, -3, 1, 2, 2, -6, 4])
    polygon(c, '#ff3374', [-3, 10, 4, 2, 7, 5, 5, 10], ink, 2)
    glow(c, 3, 6, 7 + 2 * pulse, '#ff253e')
    polygon(c, '#fff37f', [0, 9, 4, 4, 5, 8])
    polygon(c, '#fff7f0', [8, 4, 15, 6, 8, 8], ink, 1.5)
    c.restore()
  }
  polygon(c, trim, [-16, 0, -10, -4, -4, 0, -10, 4], ink)
  dot(c, -10, 0, 2, '#fff3f6')
}

function drawTank(c: Context, tank: Tank, player: Member, time: number, tread: number, recoil: number) {
  const color = COLORS[player.color]
  const viper = player.model === 1
  const titan = player.model === 2
  c.save()
  c.translate(tank.x, tank.y)
  if (player.boss) {
    glow(c, 0, 0, 38 + Math.sin(time / 175) * 5, '#e20075')
    c.scale(1.12, 1.12)
  }
  c.save()
  c.translate(0, 3.5)
  c.rotate(tank.angle)
  box(c, -18, -17, 36, 35, 6, '#00102677')
  c.restore()
  c.rotate(tank.angle)
  if (tank.power === 'speed') {
    for (let j = 0; j < 2; j++) {
      const x = -13 - ((time / 20 + j * 9) % 18)
      polygon(c, '#a0ff57', [x, -8, x + 6, 0, x, 8, x + 4, 8, x + 10, 0, x + 4, -8], '#173b45')
    }
  }
  box(c, -15, -13, 30, 26, 4, '#12243c', ink, 3)
  for (const y of [-12, 12]) {
    box(c, -17, y - 4.4, 34, 8.8, 3.5, '#1b2c45', ink, 3.3)
    // Adjacent tread links don't overlap. Draw all links, then all their highlights.
    const first = -16 + (tread % 5)
    c.beginPath()
    for (let x = first; x < 13; x += 5) c.roundRect(x, y - 3.4, 3.5, 6.8, 0.8)
    finish(c, '#495d72')
    c.beginPath()
    for (let x = first; x < 13; x += 5) c.roundRect(x, y - 3.4, 3.5, 1.5, 0.5)
    finish(c, '#7c93a4')
  }
  if (viper) {
    polygon(c, color, [-15, -12, 9, -10, 17, 0, 9, 10, -15, 12], ink, 3)
  } else {
    box(c, -15, -11, 30, 22, titan ? 2 : 5, color, ink, 3)
  }
  box(c, -14, 6, 26, 4, 1, '#08142d51')
  box(c, -13, -10, 24, 2, 1, '#ffffff99')
  for (const y of [-6, 0, 6]) box(c, -14.5, y - 1.4, 4, 2.8, 0.7, '#10233d')
  for (const y of [-7, 7]) box(c, 11, y - 1.5, 3.5, 3, 0.8, '#fffbd2', '#3c3b37', 1)

  // The muzzle kicks independently from the chassis.
  c.translate(-3 * recoil, 0)
  for (const y of titan ? [-5, 5] : [0]) {
    const length = viper ? 28 : 24
    const r = viper || titan ? 2.6 : 4.2
    box(c, 0, y - r, length, r * 2, 1, '#607e9b', ink, 3.8)
    box(c, 0, y - r, length, r, 1, '#d5e6f2')
    box(c, length - 7, y - r - 1, 7, 2 * r + 2, 1.4, color, ink, 3)
    box(c, length - 6, y - r, 5, 1.5, 0.7, '#ffffff99')
    box(c, length - 7, y + r - 2, 7, 3, 1, '#000d304a')
    if (tank.power === 'spread') box(c, length - 2, y - r - 1, 3, 2 * r + 2, 1, '#ffaf19', ink)
  }
  if (player.boss) {
    beastTurret(c, time)
  } else {
    const r = viper ? 8 : 10
    box(c, -r, -r, 2 * r, 2 * r + 2, titan ? 4 : 8, color, ink, 3.6)
    box(c, -r, -r + 3, 2 * r, 2 * r, titan ? 4 : 8, '#04102e47')
    box(c, -r, -r, 2 * r, 2 * r - 2, titan ? 4 : 8, color)
    box(c, -r + 4, -r + 1.5, r, 2, 1, '#ffffff9e')
    star(c, 0, 0, viper ? 5 : 6.5, player.color === 9 ? ink : '#fff', 5, 0.5, '#000e2b4d')
  }
  if (recoil > 0) {
    glow(c, 26, 0, 17 * recoil, '#ffc033')
    star(c, 26, 0, 12 * recoil, '#fffacc', 7, 0.44)
  }
  c.restore()

  if (tank.protected || tank.power === 'shield') {
    if (tank.protected) c.setLineDash([5, 3])
    dot(
      c,
      tank.x,
      tank.y,
      24 + Math.sin(time / 165),
      '#49ffff20',
      tank.protected ? '#fff' : powerColor.shield,
      3,
    )
    c.setLineDash([])
    c.beginPath()
    c.arc(tank.x, tank.y, 22, time / 700, time / 700 + 0.92)
    c.strokeStyle = '#e2ffff'
    c.lineWidth = 2
    c.stroke()
  }
}

function label(c: Context, tank: Tank, text: string, alpha: number, teams: boolean, alive: Tank[]) {
  c.save()
  c.globalAlpha = alpha
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  const boss = tank.id === beast.id
  c.font = boss ? '15px "Lilita One", sans-serif' : '900 14px "Nunito Variable", sans-serif'
  const half = Math.min(72, c.measureText(text).width / 2 + 7)
  const offset = boss ? 46 : teams ? 43 : 40
  const direction = labelDirection(tank, alive, half, offset)
  const x = Math.min(WIDTH - 15 - half, Math.max(half + 15, tank.x))
  c.translate(x, tank.y + direction * offset)
  const bg = boss ? '#ed1655' : '#081b31cc'
  const border = boss ? ink : undefined
  box(c, -half, -10, 2 * half, 20, 8, bg, border, 3)
  const pointer = tank.x - x
  if (!teams)
    polygon(
      c,
      bg,
      [pointer - 6, -9 * direction, pointer, -16 * direction, pointer + 6, -9 * direction],
      border,
      2,
    )
  c.fillStyle = '#fff'
  c.fillText(text, 0, 0.9, half * 2 - 10)
  c.restore()
}

function markSelf(c: Context, tank: Tank, alive: Tank[], focus: number, pulse: number) {
  const gold = '#ffe338'
  c.save()
  c.translate(tank.x, tank.y)
  if (focus > 0) {
    // Open corners leave the turret, team ring and spawn shield unobstructed.
    const edge = 28 + 5 * pulse
    c.globalAlpha = focus
    c.beginPath()
    for (let i = 0; i < 4; i++) {
      c.moveTo(-edge, -edge + 12)
      c.lineTo(-edge, -edge)
      c.lineTo(-edge + 12, -edge)
      c.rotate(Math.PI / 2)
    }
    c.strokeStyle = ink
    c.lineWidth = 7
    c.stroke()
    c.strokeStyle = gold
    c.lineWidth = 3.8
    c.stroke()
    c.globalAlpha = 1
  }
  const scale = 1 + 0.58 * focus
  const offset = pointerOffset(tank, alive, 22 * scale, focus, pulse)
  const direction = Math.sign(offset)
  const x = Math.max(22 * scale + 5, Math.min(WIDTH - 22 * scale - 5, tank.x))
  c.translate(x - tank.x, offset)
  c.scale(scale, scale)
  const tip = (tank.x - x) / scale
  box(c, -22, -10, 44, 20, 7, gold, ink, 3.6)
  polygon(c, gold, [tip - 7, -9 * direction, tip, -16 * direction, tip + 7, -9 * direction], ink, 3)
  c.fillStyle = gold
  c.fillRect(tip - 7, direction === -1 ? 7 : -10, 14, 3)
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  c.font = '16px "Lilita One", sans-serif'
  c.fillStyle = ink
  c.fillText('YOU', 0, 1)
  c.restore()
}

const trails = {
  own: [-23, 0, 0, -4, 0, 4],
  ally: [-15, 0, 0, -3, 0, 3],
  enemy: [-26, -4, 0, -5, 0, 5, -26, 4, -17, 0],
}
const diamond = [-6, 0, 0, -6, 6, 0, 0, 6]
const highlight = [-1.8, 0, 1, -2.8, 3.8, 0, 1, 2.8]

function drawShot(c: Context, shot: Shot, kind: ShotKind) {
  c.save()
  c.translate(shot.x, shot.y)
  c.rotate(Math.atan2(shot.vy, shot.vx))
  const color = shotColors[kind]
  c.globalAlpha = kind === 'ally' ? 0.65 : 0.9
  polygon(c, color, trails[kind])
  c.globalAlpha = 1
  glow(c, 0, 0, 13, color)
  if (kind === 'enemy') {
    polygon(c, color, diamond, '#570e2a', 3)
    polygon(c, '#fff', highlight)
  } else {
    dot(c, 0, 0, SHOT_RADIUS, color, ink, 3)
    if (kind === 'ally') dot(c, 0, 0, 2.6, '#073752')
    else dot(c, 1, 0, 2.7, '#fff')
  }
  c.restore()
}

type Effect = Vec & {
  kind: 'smoke' | 'blast' | 'impact' | 'contact' | 'ring' | 'track'
  target?: string
  start: number
  life: number
  color: string
  angle: number
}
type Scene = {
  code: string
  round: number
  theme: Theme
  walls: Wall[]
  backdrop: HTMLCanvasElement
  scale: number
  last: Frame
  roster: Member[]
  members: Map<string, Member>
  alive: Tank[]
  effects: Effect[]
  recoil: Map<string, number>
  treads: Map<string, number>
  focusStart?: number
  reducedMotion: boolean
}

const scenes = new WeakMap<Context, Scene>()

function sameWalls(a: Wall[], b: Wall[]) {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const p = a[i]
    const q = b[i]
    if (p.x !== q.x || p.y !== q.y || p.w !== q.w || p.h !== q.h) return false
  }
  return true
}

function sceneFor(c: Context, room: Room, frame: Frame): Scene {
  const scale = Math.min(2.5, Math.max(1, Math.ceil(c.getTransform().a * 2) / 2))
  const cache = scenes.get(c)
  if (
    cache &&
    cache.code === room.code &&
    cache.round === room.round &&
    cache.theme === room.theme &&
    cache.last.tick <= frame.tick &&
    sameWalls(cache.walls, room.walls)
  ) {
    cache.walls = room.walls
    if (cache.scale !== scale) {
      cache.scale = scale
      cache.backdrop = scenery(c, room.walls, scale, room.theme)
    }
    return cache
  }
  const scene: Scene = {
    code: room.code,
    round: room.round,
    walls: room.walls,
    theme: room.theme,
    scale,
    backdrop: scenery(c, room.walls, scale, room.theme),
    last: frame,
    roster: [],
    members: new Map(),
    alive: [],
    effects: [],
    recoil: new Map(),
    treads: new Map(),
    reducedMotion: typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches,
  }
  scenes.set(c, scene)
  return scene
}

function animate(scene: Scene, frame: Frame, members: Map<string, Member>, time: number) {
  const last = scene.last
  const add = (kind: Effect['kind'], { x, y }: Vec, life: number, color = '', angle = 0) =>
    scene.effects.push({ kind, x, y, life, start: time, color, angle })

  for (let i = 0; i < frame.tanks.length; i++) {
    const t = frame.tanks[i]
    const before = last.tanks[i]?.id === t.id ? last.tanks[i] : last.tanks.find((p) => p.id === t.id)
    if (!before?.alive) continue
    if (!t.alive) {
      add('smoke', t, 1000)
      add('blast', t, 430, COLORS[members.get(t.id)?.color ?? 0])
      continue
    }
    if (t.power !== before.power) add('ring', t, 320, powerColor[(t.power ?? before.power)!])
    if (t.x === before.x && t.y === before.y) continue
    const travel = Math.hypot(t.x - before.x, t.y - before.y)
    const previous = scene.treads.get(t.id) ?? 0
    const stride = previous + travel
    if (Math.floor(stride / 7) !== Math.floor(previous / 7)) add('track', t, 580, '', t.angle)
    scene.treads.set(t.id, stride)
  }

  // Local contacts and bounces can begin between snapshots. The same pellet
  // can change ID when acknowledged, so deduplicate sparks by target.
  let j = 0
  for (const raw of frame.shots) {
    const shot = visibleShot(raw)
    while (j < last.shots.length && last.shots[j].id < shot.id) j++
    const prev = last.shots[j]?.id === shot.id ? visibleShot(last.shots[j]) : undefined
    if (shot.contact) {
      if (last.shots.some((s) => visibleShot(s).contact === shot.contact)) continue
      if (scene.effects.some((e) => e.kind === 'contact' && e.target === shot.contact)) continue
      scene.effects.push({
        kind: 'contact',
        target: shot.contact,
        x: shot.x,
        y: shot.y,
        start: time,
        life: scene.reducedMotion ? 100 : 245,
        color: '#ffda28',
        angle: Math.atan2(-shot.vy, -shot.vx),
      })
    } else if (!prev) {
      scene.recoil.set(shot.owner, time)
    } else if (Math.abs(prev.vx - shot.vx) + Math.abs(prev.vy - shot.vy) > 2) {
      add('impact', shot, 150, '#fff2a5', Math.atan2(shot.vy, shot.vx))
    }
  }
  scene.last = frame
  let retained = 0
  for (const e of scene.effects) {
    if (time - e.start < e.life) scene.effects[retained++] = e
  }
  scene.effects.length = retained
}

function drawEffect(c: Context, e: Effect, time: number) {
  const p = (time - e.start) / e.life
  c.save()
  c.translate(e.x, e.y)
  c.rotate(e.angle)
  c.globalAlpha = 1 - p
  if (e.kind === 'track') {
    c.fillStyle = '#09163343'
    c.fillRect(-3, -15, 4, 7)
    c.fillRect(-3, 9, 4, 7)
  } else if (e.kind === 'smoke') {
    dot(c, 0, 0, 18, '#09152cca')
    for (let i = 0; i < 7; i++) {
      const x = Math.sin(i * 2) * (9 + p * 16),
        y = Math.cos(i * 3) * (9 + p * 8) - p * 23
      dot(c, x, y, 8 + 5 * p, i % 2 ? '#465060' : '#283040', '#18243d', 3)
      dot(c, x - 2, y - 5, 3, '#ffffff21')
    }
  } else if (e.kind === 'blast') {
    const radius = 10 + Math.sin(Math.pow(p, 0.65) * Math.PI) * 33
    c.rotate(0.3 * p)
    star(c, 0, 0, radius, '#ff6f2d', 9, 0.56, '#592437')
    star(c, 0, 0, radius * 0.78, '#ffcb33', 9)
    star(c, 0, 0, radius * 0.53, '#fffbd8', 9)
    for (let j = 0; j < 12; j++) {
      c.rotate(TAU / 12)
      const x = 5 + ((j % 3) * 14 + 45) * Math.sqrt(p)
      box(c, x, -2, 6, 4, 0.5, j % 3 === 0 ? e.color : '#fff1a6', j % 3 === 0 ? ink : undefined)
    }
  } else if (e.kind === 'ring') {
    dot(c, 0, 0, 15 + p * 22, '#ffffff16', e.color, 3.5)
  } else if (e.kind === 'contact') {
    // A small glint, distinct from the server-confirmed explosion and shield ring.
    star(c, 0, 0, 12 * (1 - p), '#fffce3', 6, 0.4, e.color)
    if (e.life > 100) {
      c.rotate(-1.1)
      for (let i = 0; i < 5; i++) {
        const x = 5 + (14 + (i % 2) * 8) * Math.sqrt(p)
        box(c, x, -1.25, 6 - 4 * p, 2.5, 1, i % 2 ? e.color : '#fffce3')
        c.rotate(0.55)
      }
    }
  } else {
    star(c, 0, 0, 12 * (1 - p), e.color, 6, 0.35)
    for (let i = -1; i < 2; i++) dot(c, 5 + 10 * p, i * (6 + 12 * p), 1.7, '#fff')
  }
  c.restore()
}

function teamMark(c: Context, t: Tank, player: Member, local: boolean) {
  const color = player.team === 0 ? '#2794ff' : '#ff474d'
  c.save()
  c.translate(t.x, t.y)
  dot(c, 0, 0, 21, color + '33', '#07152da8', 5.5)
  dot(c, 0, 0, 21, '#00000000', color, 3)
  c.translate(0, t.y < 64 ? 26 : -26)
  if (t.y < 64) c.scale(1, -1)
  if (!local) polygon(c, color, [-8, -4, 0, -1, 8, -4, 8, 1, 0, 5, -8, 1], '#07152d', 3)
  c.restore()
}

export function drawArena(
  c: Context,
  room: Room,
  frame: Frame,
  myId: string,
  time: number,
  focusTick: number,
  localFireTime?: number,
): void {
  const scene = sceneFor(c, room, frame)
  const { members, alive } = scene
  if (scene.roster !== room.players) {
    scene.roster = room.players
    members.clear()
    for (const player of room.players) members.set(player.id, player)
    if (room.mode === 'beast') members.set(beast.id, beast)
  }
  animate(scene, frame, members, time)
  c.save()
  c.lineJoin = 'round'
  c.lineCap = 'round'
  c.drawImage(scene.backdrop, 0, 0, WIDTH, HEIGHT)
  weather(c, room.theme, time)
  for (const e of scene.effects) if (e.kind === 'track' || e.kind === 'smoke') drawEffect(c, e, time)
  for (const p of frame.pickups) pickup(c, p, time)

  let living = 0
  let me: Tank | undefined
  for (const t of frame.tanks) {
    if (!t.alive) continue
    alive[living++] = t
    if (t.id === myId) me = t
    const player = members.get(t.id)
    if (!player) continue
    if (room.mode === 'teams') teamMark(c, t, player, t.id === myId)
    const firedAt = t.id === myId && localFireTime !== undefined ? localFireTime : scene.recoil.get(t.id)
    const recoil = Math.min(1, Math.max(0, 1 - (time - (firedAt ?? -Infinity)) / 120))
    drawTank(c, t, player, time, scene.treads.get(t.id) ?? 0, recoil)
  }
  alive.length = living
  for (const e of scene.effects) if (e.kind !== 'track' && e.kind !== 'smoke') drawEffect(c, e, time)
  const opening = Math.min(1, (110 - frame.tick) / 40)
  for (const t of alive) {
    if (t.id === myId) continue
    const player = members.get(t.id)
    if (player?.boss) label(c, t, 'BEAST', 1, false, alive)
    else if (player && opening > 0) label(c, t, player.name, opening, room.mode === 'teams', alive)
  }
  if (me) {
    // Start on the first visible frame after a spawn or long connection gap.
    if (scene.focusStart === undefined || focusTick > scene.focusStart) scene.focusStart = frame.tick
    const focus = Math.min(1, Math.max(0, (102 - (frame.tick - scene.focusStart)) / 36))
    if (room.phase === 'countdown') {
      const shade = c.createRadialGradient(me.x, me.y, 70, me.x, me.y, 175)
      shade.addColorStop(0, '#06123400')
      shade.addColorStop(1, '#0612344d')
      c.fillStyle = shade
      c.fillRect(0, 0, WIDTH, HEIGHT)
    }
    const pulse = scene.reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(time / 135)
    markSelf(c, me, alive, focus, pulse)
  } else {
    scene.focusStart = undefined
  }

  // Even when a tank is obscured by effects or a nameplate, every projectile stays visible.
  const myTeam = members.get(myId)?.team
  for (const raw of frame.shots) {
    const s = visibleShot(raw)
    if (!s.contact) drawShot(c, s, shotKind(room.mode, s.owner, myId, members.get(s.owner)?.team, myTeam))
  }
  c.restore()
}
