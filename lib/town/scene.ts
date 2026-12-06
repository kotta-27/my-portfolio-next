import * as THREE from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { createBrickMaterial } from '@/lib/bricks/geometry'
import { axleGeometry, cylinderZ, gearGeometry, liftarmGeometry, toothCenter } from '@/lib/bricks/technic'
import type { Section } from '@/lib/town/sections'
import { Sfx } from '@/lib/town/sfx'
import { propStore } from '@/lib/town/store'

/*
 * トップの「レゴの街」。プロムナード沿いに建物が 5 つ並び、それぞれがサイトのセクション。
 * 人形が歩いて建物の前に着くと onArrive が呼ばれ、画面の側（components/town/TownView.tsx）がその中身を開く。
 * 寸法は mm（1 スタッド 8mm、ブロック 1 段 9.6mm）。人形は高さ約 40mm で、オリジナルの形。
 * 手前の歩道のベンチと、レバー（LIGHTS）・札（LANGUAGE）は、長押しで持ち上げて、スタッドに合わせて置き直せる（Clutch と同じ手触り。置ける範囲は道の手前の歩道だけ）。
 * three は大きいので、このファイルは TownView が動的に読み込む。
 */

const P = 8
const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
const PLATE = 3.2
const BR = PLATE * 3

const COL = {
  plate: '#C9D0D8',
  path: '#EEF0F2',
  white: '#F4F4F2',
  light: '#DCE1E6',
  gray: '#A0A5A9',
  dark: '#5B6064',
  navy: '#1B2B3D',
  teal: '#0C7A7C',
  coral: '#C84A2C',
  mustard: '#F4B01C',
  leaf: '#3F7F68',
  trunk: '#6B4A35',
  skin: '#F0D2A8',
  black: '#26292C',
}
type Col = keyof typeof COL

export type TownInput = {
  /** 建物の看板。看板には title（英字）だけを書く。sub は WebGL が使えないときのリンクの文字に使う */
  labels: Record<Section, { title: string; sub: string }>
  /** 工房の窓に飾る作品の画像（3 枚） */
  workImages: string[]
  /** 4 階建ての各階のロゴ。下の階（古い会社）から順に */
  careerLogos: string[]
  /** 手前の歩道に立てる、外へのリンクの看板。icon は SVG のマークアップ（色は fg で塗る） */
  links: { href: string; label: string; icon: string; bg: string; fg: string }[]
  onLink: (href: string) => void
  /** 手前の左のレバーを倒した（ライト / ダークを入れ替える） */
  onToggleTheme: () => void
  /** 今の言語（札の最初の向き）。札を押したらすぐ onToggleLang を呼ぶ（文言の取り直しは、札が回っているあいだに進む） */
  lang: 'ja' | 'en'
  onToggleLang: () => void
  /** 今がダークか（レバーの最初の向き） */
  dark: boolean
  /** パネルを開いているあいだ、今いる建物と人形のほかを、背景の色へ褪せさせる（後ろの街がうるさくならないように） */
  focusDim?: boolean
  reducedMotion: boolean
  onArrive: (id: Section) => void
  /** 人形が歩き出した（パネルを閉じる合図）。toStreet は、どの建物にも向かわず通りに出たとき（← → ↓ キー） */
  onLeave: (toStreet: boolean) => void
  /** 人形に一番近い建物が変わった（スマホの下の地図で、今いる場所を示す） */
  onNear?: (id: Section) => void
  /** タッチの端末で、押した場所に出すスティック（HTML）。中の要素がつまみ。街が位置と傾きを合わせる */
  stick?: HTMLElement | null
  /** 人形の頭の右横に出す、歩き方の吹き出し（HTML）。タッチの端末かどうかは data-touch で伝える（中身が変わる）。街が位置と data-state（off / on / gone）を合わせる */
  bubble?: HTMLElement | null
  onReady: () => void
}

export type TownBench = {
  /** その建物の前まで歩く。open: false なら、着いてもパネルを開かず、建物を弾ませて入口を示すだけ（最初の 1 回） */
  goTo: (id: Section, opts?: { open?: boolean }) => void
  /** パネルが開いているか（と、その幅 px）。開いているあいだは、人形がパネルに隠れないよう絵をずらす */
  /** sheet: スマホで下から出るパネルが、画面の高さのどれだけを覆っているか（0〜1） */
  setPanelOpen: (open: boolean, width?: number, sheet?: number) => void
  /** ほかの場所でライト / ダークが切り替わったとき、レバーを合わせる */
  setDark: (dark: boolean) => void
  /** 言語が切り替わったとき、札をその言語の面へ回す（札から切り替えたときは、すでにその向き） */
  setLang: (lang: 'ja' | 'en') => void
  dispose: () => void
}

export function mountTown(host: HTMLElement, input: TownInput): TownBench {
  const disposers: (() => void)[] = []
  let needsRender = true
  // 冬（12〜2 月）のあいだ、街に雪が積もり、雪が降る（見る人の端末の日付で決める）
  const winter = [11, 0, 1].includes(new Date().getMonth())

  // ───────── 部品 ─────────
  const mats = new Map<string, THREE.MeshPhysicalMaterial>()
  const mat = (c: Col) => {
    let m = mats.get(c)
    if (!m) {
      m = createBrickMaterial(COL[c])
      mats.set(c, m)
    }
    return m
  }
  const glass = new THREE.MeshPhysicalMaterial({ color: '#2A4560', roughness: 0.08, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.05 })

  const normalise = (g: THREE.BufferGeometry) => {
    const n = g.index ? g.toNonIndexed() : g
    for (const name of Object.keys(n.attributes)) if (!['position', 'normal', 'uv'].includes(name)) n.deleteAttribute(name)
    return n
  }
  const studProfile = [[0, 0], [2.4, 0], [2.4, 1.42], [2.32, 1.6], [2.12, 1.7], [0, 1.7]].map(([a, b]) => new THREE.Vector2(a, b))
  const geoCache = new Map<string, THREE.BufferGeometry>()
  /** w × d スタッド、高さ h プレート分のブロック。足元の中心が原点 */
  const blockGeo = (w: number, d: number, h: number, studs = true) => {
    const key = `${w}|${d}|${h}|${studs}`
    const hit = geoCache.get(key)
    if (hit) return hit
    const H = h * PLATE
    const body = new RoundedBoxGeometry(w * P - 0.2, H, d * P - 0.2, 2, 0.35)
    body.translate(0, H / 2, 0)
    const parts: THREE.BufferGeometry[] = [normalise(body)]
    if (studs) {
      for (let i = 0; i < w; i++)
        for (let j = 0; j < d; j++) {
          const s = new THREE.LatheGeometry(studProfile, 14)
          s.translate((i + 0.5 - w / 2) * P, H, (j + 0.5 - d / 2) * P)
          parts.push(normalise(s))
        }
    }
    const g = mergeGeometries(parts, false)
    if (!g) throw new Error('block geometry')
    geoCache.set(key, g)
    return g
  }
  const put = (parent: THREE.Object3D, geo: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0) => {
    const mesh = new THREE.Mesh(geo, m)
    mesh.position.set(x, y, z)
    mesh.castShadow = mesh.receiveShadow = true
    parent.add(mesh)
    return mesh
  }
  /**
   * 屋根の斜めのブロック（スロープ）。長さ len スタッド（x 方向）、奥行き run スタッド（z 方向）、高さはブロック 1 段。
   * 後ろの 1 スタッド分が平らでスタッドが 1 列、そこから前（+z）へ向かって下がる。足元の中心が原点。
   * run が 2 なら 45°、3 なら 33° くらい。
   */
  const slopeGeo = (len: number, run: number) => {
    const key = `slope|${len}|${run}`
    const hit = geoCache.get(key)
    if (hit) return hit
    const half = (run * P) / 2 - 0.1
    const lip = 1.6
    const shape = new THREE.Shape()
    shape.moveTo(-half, 0)
    shape.lineTo(half, 0)
    shape.lineTo(half, lip)
    shape.lineTo(-half + P - 0.1, BR)
    shape.lineTo(-half, BR)
    shape.closePath()
    const L = len * P - 0.2
    const body = new THREE.ExtrudeGeometry(shape, { depth: L, bevelEnabled: false })
    body.rotateY(-Math.PI / 2)
    body.translate(L / 2, 0, 0)
    const parts: THREE.BufferGeometry[] = [normalise(body)]
    for (let i = 0; i < len; i++) {
      const st = new THREE.LatheGeometry(studProfile, 14)
      st.translate((i + 0.5 - len / 2) * P, BR, -half + P / 2)
      parts.push(normalise(st))
    }
    const g = mergeGeometries(parts, false)
    if (!g) throw new Error('slope geometry')
    geoCache.set(key, g)
    return g
  }
  /**
   * 切妻の屋根。棟（てっぺん）が x 方向に通り、前（+z）と後ろ（-z）へ下がる。足元の中心が原点、幅 w・奥行き d スタッド。
   * 段ごとにスロープを run - 1 スタッドずつ内へ寄せて積み、間は普通のブロックで埋める。てっぺんは平らなスタッドの列になる
   */
  const gableRoof = (parent: THREE.Object3D, w: number, d: number, run: number, c: Col, y0: number, z0: number) => {
    const step = run - 1
    // 45° の面は、この向きのカメラでは光源の照り返しをまともに受けて白っぽく飛ぶので、屋根だけ艶を抑えた材質にする
    const key = `roof|${c}`
    let m = mats.get(key)
    if (!m) {
      m = createBrickMaterial(COL[c])
      m.clearcoat = 0
      m.roughness = 0.9
      m.sheen = 0
      m.envMapIntensity = 0.35
      mats.set(key, m)
    }
    let tiers = 0
    for (let k = 0; ; k++) {
      const front = k * step // 前のスロープが占める最初の列（前の端から数えて）
      if (2 * (front + run) > d) break
      tiers = k + 1
      const zOf = (row: number, n: number) => z0 + d * P / 2 - (row + n / 2) * P // 前の端から row 列目から n 列の中心
      const y = y0 + k * BR
      put(parent, slopeGeo(w, run), m, 0, y, zOf(front, run))
      const back = put(parent, slopeGeo(w, run), m, 0, y, zOf(d - front - run, run))
      back.rotation.y = Math.PI
      const fill = d - 2 * (front + run)
      if (fill > 0) put(parent, blockGeo(w, fill, 3, false), m, 0, y, zOf(front + run, fill))
    }
    // 雪: 屋根全体に、均等な薄い層で積もる（ふちは 2mm だけ屋根の色を残す）。
    // 斜面の高さは、段ごとのスロープの下の縁（高さ 1.6）を結んだ線のすぐ上（段の角が雪を突き抜けないように）
    const rise = BR / (step * P)
    const ridge = tiers * BR + 1.7
    snowField(parent, w * P, d * P, 0, y0, z0, { t: 2.2, r: 1.6, inset: 2, wob: 0, lump: 0, sink: 1.5, base: (lz) => Math.min(1.9 + rise * ((d * P) / 2 - Math.abs(lz)), ridge) })
  }
  /** ブロックを n 段積む（一番上だけスタッド付き）。x, z は足元の中心。積んだ上面の高さを返す */
  const stack = (parent: THREE.Object3D, w: number, d: number, n: number, c: Col | THREE.Material, x: number, z: number, y0 = 0, studsOnTop = true) => {
    const m = typeof c === 'string' ? mat(c) : c
    for (let i = 0; i < n; i++) put(parent, blockGeo(w, d, 3, studsOnTop && i === n - 1), m, x, y0 + i * BR, z)
    return y0 + n * BR
  }
  const box = (w: number, h: number, d: number, r = 0.4) => {
    const g = new RoundedBoxGeometry(w, h, d, 2, r)
    g.translate(0, h / 2, 0)
    return g
  }
  // ───────── 積もった雪 ─────────
  // 真っ白だと光で飛んで、表面のでこぼこが見えなくなるので、少し青みの灰色に落とす（光が当たると白く見える）
  const snowMat = new THREE.MeshStandardMaterial({ color: '#D3DCE8', roughness: 1, metalness: 0, envMapIntensity: 0.4 })
  disposers.push(() => snowMat.dispose())
  let snowSeed = 0
  /**
   * 積もった雪。w × d（mm）の面の上に、ふちが丸く盛り上がる雪を載せる。中心が原点で、y は載せる面の高さ。
   * 雪のふちは波打たせて、載せた面（屋根の色）がふちに残るようにする。
   *   t: 厚み / r: ふちの丸み（ふちから何 mm で厚みが出きるか） / inset: ふちからどれだけ内に寄せるか / wob: ふちの波の深さ
   *   eaves: 波打たせるのを前後（z）のふちだけにする（切妻の屋根の軒先） / round: 四角でなく丸く積もらせる（地面の雪だまり）
   *   lump: 表面のでこぼこの強さ（0 で平ら。屋根は平らにする）
   *   gaps: 所々に雪のない所をつくる（0〜1。大きいほど切れ目が増える）
   *   sink: ふちの外を、面の中へどこまで沈めるか（面の厚みより浅く）
   *   base: 面が平らでないとき、z ごとの面の高さ（切妻の屋根）
   */
  const snowField = (
    parent: THREE.Object3D,
    w: number,
    d: number,
    x: number,
    y: number,
    z: number,
    o: { t: number; r: number; inset: number; wob: number; eaves?: boolean; round?: boolean; sink?: number; lump?: number; gaps?: number; base?: (lz: number) => number },
  ) => {
    if (!winter) return
    const seed = ++snowSeed * 12.9898
    // ふちの丸みが粗くならないよう、丸みが小さいほど細かく割る
    const cell = Math.max(1, Math.min(2.2, Math.min(w, d) / 8, o.r / 2.5))
    const nx = Math.round(w / cell)
    const nz = Math.round(d / cell)
    const plane = new THREE.PlaneGeometry(w, d, nx, nz)
    plane.rotateX(-Math.PI / 2)
    const pos = plane.getAttribute('position')
    const cover = new Float32Array(pos.count)
    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i)
      const lz = pos.getZ(i)
      // ゆるい波（-1〜1）。ふちの線と、表面のでこぼこに使う
      const n = Math.sin(lx * 0.23 + seed) * Math.cos(lz * 0.19 + seed * 1.7) * 0.6 + Math.sin(lx * 0.11 + lz * 0.13 + seed * 0.5) * 0.4
      const wave = (o.wob * (n + 1)) / 2
      const edge = o.round
        ? Math.min(w, d) / 2 - Math.hypot(lx, lz) - wave
        : Math.min(w / 2 - Math.abs(lx) - (o.eaves ? 0 : wave), d / 2 - Math.abs(lz) - wave)
      // e: 雪のふちからの距離（mm）。内側が正
      let e = edge - o.inset
      if (o.gaps) {
        // 所々、雪のない所をつくる: 大きくうねる波が高い所を、雪の切れ目にする（波の傾きがおよそ 0.1 / mm なので、10 倍して mm に直す）
        const g = Math.sin(lx * 0.12 + seed * 3.1) * Math.sin(lz * 0.15 + seed * 0.7) * 0.6 + Math.sin((lx + lz) * 0.07 + seed * 1.3) * 0.4
        e = Math.min(e, (1 - o.gaps - g) * 10)
      }
      const c = clamp01(e / o.r)
      cover[i] = e
      const lump = 1 + (o.lump ?? 0.2) * Math.sin(lx * 0.37 + seed * 2.1) * Math.sin(lz * 0.31 + seed)
      // ふちの外は、面の中へ急に沈める（ふちが格子の目に沿ってガタつかず、なめらかな線で終わる）
      // 沈める深さは、載せる面の厚みの中に収める（薄い屋根の板の下から、はみ出さないように）
      pos.setY(i, (o.base?.(lz) ?? 0) + o.t * Math.sqrt(1 - (1 - c) ** 2) * lump - 0.3 + Math.max(-(o.sink ?? 2.4), Math.min(0, e) * 2))
    }
    // 雪のふちから離れた外側の三角形は捨てる（沈める分の 1 回りだけ残す）
    const out = -cell
    const index = plane.getIndex()
    if (!index) return
    const kept: number[] = []
    for (let i = 0; i < index.count; i += 3) {
      const [a, b, c] = [index.getX(i), index.getX(i + 1), index.getX(i + 2)]
      if (cover[a] > out || cover[b] > out || cover[c] > out) kept.push(a, b, c)
    }
    plane.setIndex(kept)
    plane.computeVertexNormals()
    disposers.push(() => plane.dispose())
    put(parent, plane, snowMat, x, y, z)
  }
  /** 上に載る、雪の丸いこんもり（街灯の頭・木のてっぺん）。半径 r、高さは r × flat */
  const snowDome = (parent: THREE.Object3D, r: number, flat: number, x: number, y: number, z: number) => {
    if (!winter) return
    const g = new THREE.SphereGeometry(r, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2)
    g.scale(1, flat, 1)
    disposers.push(() => g.dispose())
    put(parent, g, snowMat, x, y, z)
  }
  const fontFamily = getComputedStyle(document.body).fontFamily

  /** 文字の看板。キャンバスに書いて、前の面にだけ貼る */
  const sign = (text: string, sub: string, w: number, h: number, bg: string, fg: string) => {
    const c = document.createElement('canvas')
    c.width = 512
    c.height = Math.round((512 * h) / w)
    const ctx = c.getContext('2d')
    if (!ctx) throw new Error('2d context unavailable')
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, c.width, c.height)
    ctx.fillStyle = fg
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = `800 ${sub ? c.height * 0.46 : c.height * 0.58}px ${fontFamily}`
    ctx.fillText(text, c.width / 2, sub ? c.height * 0.4 : c.height * 0.52)
    if (sub) {
      ctx.globalAlpha = 0.7
      ctx.font = `700 ${c.height * 0.2}px ${fontFamily}`
      ctx.fillText(sub, c.width / 2, c.height * 0.78)
    }
    const tex = new THREE.CanvasTexture(c)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 8
    const face = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5 })
    const side = new THREE.MeshStandardMaterial({ color: bg, roughness: 0.5 })
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 1.6), [side, side, side, side, face, side])
    m.castShadow = true
    return m
  }

  /** 画像を貼った板（工房の窓の作品、会社のロゴ）。cover は枠いっぱいに切り抜き、contain は白い地に収める */
  const picture = (src: string, w: number, h: number, fit: 'cover' | 'contain') => {
    const g = new THREE.Group()
    put(g, box(w + 2.4, h + 2.4, 1.6, 0.5), mat('white'), 0, -1.2, 0)
    const c = document.createElement('canvas')
    c.width = fit === 'cover' ? 512 : 256
    c.height = Math.round((c.width * h) / w)
    const tex = new THREE.CanvasTexture(c)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 8
    const img = new Image()
    img.onload = () => {
      const ctx = c.getContext('2d')
      if (!ctx) return
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, c.width, c.height)
      // SVG は大きさを持たないことがあるので、0 のときは正方形とみなす
      const iw = img.naturalWidth || 256
      const ih = img.naturalHeight || 256
      if (fit === 'cover') {
        const s = Math.max(c.width / iw, c.height / ih)
        ctx.drawImage(img, (c.width - iw * s) / 2, 0, iw * s, ih * s)
      } else {
        const s = Math.min((c.width * 0.8) / iw, (c.height * 0.8) / ih)
        ctx.drawImage(img, (c.width - iw * s) / 2, (c.height - ih * s) / 2, iw * s, ih * s)
      }
      tex.needsUpdate = true
      needsRender = true
      loop()
    }
    img.src = src
    const face = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }))
    face.position.set(0, h / 2, 0.85)
    g.add(face)
    return g
  }

  // ───────── 舞台 ─────────
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.toneMapping = THREE.NeutralToneMapping
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  renderer.domElement.setAttribute('aria-hidden', 'true')
  renderer.domElement.classList.add('absolute', 'inset-0', 'block', 'h-full', 'w-full', 'cursor-grab', 'touch-none')
  host.prepend(renderer.domElement)
  const scene = new THREE.Scene()
  const pmrem = new THREE.PMREMGenerator(renderer)
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
  scene.environmentIntensity = 0.6
  const key = new THREE.DirectionalLight('#fff3e2', 2.3)
  key.position.set(-160, 320, 220)
  key.castShadow = true
  key.shadow.mapSize.set(4096, 4096)
  Object.assign(key.shadow.camera, { left: -300, right: 300, top: 220, bottom: -220, near: 10, far: 1200 })
  key.shadow.bias = -0.0004
  key.shadow.normalBias = 0.04
  scene.add(key, new THREE.HemisphereLight('#ffffff', '#8a7a68', 0.5))

  const town = new THREE.Group()
  scene.add(town)

  // ベースプレート 60 × 34。真ん中を東西に、スタッドのないタイルのプロムナードが通る
  const PW = 60
  const PD = 34
  {
    put(town, box(PW * P - 0.2, PLATE, PD * P - 0.2, 0.6), mat('plate'), 0, -PLATE, 0)
    const m4 = new THREE.Matrix4()
    const studs = new THREE.InstancedMesh(new THREE.LatheGeometry(studProfile, 12), mat('plate'), PW * PD)
    let k = 0
    for (let i = 0; i < PW; i++)
      for (let j = 0; j < PD; j++) {
        const z = (j + 0.5 - PD / 2) * P
        if (Math.abs(z) < 24) continue // タイルの下は見えない
        studs.setMatrixAt(k++, m4.makeTranslation((i + 0.5 - PW / 2) * P, 0, z))
      }
    studs.count = k
    studs.receiveShadow = true
    town.add(studs)
    const tileGeo = box(2 * P - 0.3, 1.2, 2 * P - 0.3, 0.3)
    const tile = new THREE.InstancedMesh(tileGeo, mat('path'), (PW / 2) * 3)
    const mid = new THREE.InstancedMesh(tileGeo, mat('light'), PW / 2)
    let a = 0
    let b = 0
    for (let i = 0; i < PW / 2; i++)
      for (let j = 0; j < 3; j++) {
        const x = (i * 2 + 1 - PW / 2) * P
        const z = (j - 1) * 2 * P
        if (j === 1 && i % 2 === 0) mid.setMatrixAt(b++, m4.makeTranslation(x, 0, z))
        else tile.setMatrixAt(a++, m4.makeTranslation(x, 0, z))
      }
    tile.count = a
    mid.count = b
    tile.receiveShadow = mid.receiveShadow = true
    town.add(tile, mid)
  }
  const shadowMat = new THREE.ShadowMaterial({ opacity: 0.14 })
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000).rotateX(-Math.PI / 2), shadowMat)
  floor.position.y = -PLATE - 0.1
  floor.receiveShadow = true
  scene.add(floor)

  // ───────── 降る雪（冬のあいだ） ─────────
  // 街の上の空から白い粒が降り、風でゆっくり流れながら、粒ごとに少し揺れる。地面まで落ちたら、また上から。
  // 粒ごとに大きさと濃さが違い、大きい粒ほど速く落ちる。動きを減らす設定のときは降らせない（積もった雪は見せる）。
  // 白い地面や壁の上でも見えるよう、粒のふちに薄い青みの灰色を付ける
  const SNOW = { x0: -330, x1: 370, z0: -160, z1: 180, top: 220, count: 760 }
  let snowfall: { geo: THREE.BufferGeometry; fall: Float32Array; phase: Float32Array } | null = null
  if (winter && !input.reducedMotion) {
    const pos = new Float32Array(SNOW.count * 3)
    const size = new Float32Array(SNOW.count)
    const alpha = new Float32Array(SNOW.count)
    const fall = new Float32Array(SNOW.count)
    const phase = new Float32Array(SNOW.count)
    for (let i = 0; i < SNOW.count; i++) {
      pos[i * 3] = SNOW.x0 + Math.random() * (SNOW.x1 - SNOW.x0)
      pos[i * 3 + 1] = Math.random() * SNOW.top
      pos[i * 3 + 2] = SNOW.z0 + Math.random() * (SNOW.z1 - SNOW.z0)
      // 小さい粒が多く、大きい粒は少し
      const big = Math.random() ** 2.2
      size[i] = 4.5 + big * 8
      alpha[i] = 0.55 + Math.random() * 0.45
      fall[i] = 8 + big * 10 + Math.random() * 3
      phase[i] = Math.random() * Math.PI * 2
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1))
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1))
    // 平行投影なので、粒の大きさは画面の px（端末の画素の密度を掛ける）
    const m = new THREE.ShaderMaterial({
      uniforms: { uPx: { value: renderer.getPixelRatio() } },
      vertexShader: `
        attribute float aSize;
        attribute float aAlpha;
        uniform float uPx;
        varying float vAlpha;
        void main() {
          vAlpha = aAlpha;
          gl_PointSize = aSize * uPx;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float core = 1.0 - smoothstep(0.5, 0.78, d);
          float rim = (1.0 - smoothstep(0.7, 1.0, d)) * 0.42;
          vec3 col = mix(vec3(0.55, 0.63, 0.74), vec3(1.0), core);
          gl_FragColor = vec4(col, max(core, rim) * vAlpha);
        }`,
      transparent: true,
      depthWrite: false,
    })
    const points = new THREE.Points(geo, m)
    points.frustumCulled = false
    scene.add(points)
    snowfall = { geo, fall, phase }
    disposers.push(() => {
      geo.dispose()
      m.dispose()
    })
  }
  const stepSnow = (dt: number) => {
    if (!snowfall) return
    const { geo, fall, phase } = snowfall
    const attr = geo.getAttribute('position') as THREE.BufferAttribute
    const pos = attr.array as Float32Array
    // 風: 東へゆっくり流れ、ときどき強まる
    const wind = 5 + Math.sin(clock * 0.23) * 4 + Math.sin(clock * 0.61) * 2
    for (let i = 0; i < fall.length; i++) {
      pos[i * 3] += (wind * (fall[i] / 14) + Math.sin(clock * 1.1 + phase[i]) * 3.5) * dt
      pos[i * 3 + 1] -= fall[i] * dt
      pos[i * 3 + 2] += Math.cos(clock * 0.8 + phase[i]) * 2 * dt
      if (pos[i * 3] > SNOW.x1) pos[i * 3] -= SNOW.x1 - SNOW.x0
      if (pos[i * 3 + 1] < 0) {
        pos[i * 3] = SNOW.x0 + Math.random() * (SNOW.x1 - SNOW.x0)
        pos[i * 3 + 1] = SNOW.top
        pos[i * 3 + 2] = SNOW.z0 + Math.random() * (SNOW.z1 - SNOW.z0)
      }
    }
    attr.needsUpdate = true
  }

  // ───────── 建物 ─────────
  type Building = { id: Section; group: THREE.Group; door: THREE.Vector3; x: number; pop: number }
  const buildings: Building[] = []
  // 動かした小物がぶつかってはいけないもの（建物・木・街灯・看板）
  const solids: THREE.Object3D[] = []
  const FRONT = -32 // 建物の正面の z（プロムナードの北の縁）
  const L = input.labels

  const building = (id: Section, x: number, make: (g: THREE.Group) => void) => {
    const group = new THREE.Group()
    group.position.set(x, 0, FRONT)
    group.userData.id = id
    make(group)
    town.add(group)
    solids.push(group)
    buildings.push({ id, group, door: new THREE.Vector3(x, 0, FRONT + 14), x, pop: 0 })
  }
  const windowPane = (g: THREE.Group, x: number, y: number, w: number, h: number, z = 0.6) => {
    put(g, box(w + 2, h + 2, 1.4, 0.4), mat('white'), x, y - 1, z)
    put(g, box(w, h, 1.6, 0.2), glass, x, y, z + 0.2)
  }

  // 建物の x は、屋根（台より 1〜2 ポッチ広い）どうしが重ならないように決めてある
  // ABOUT: 小さな家
  building('about', -178, (g) => {
    const w = 7
    const d = 6
    const top = stack(g, w, d, 4, 'white', 0, (-d * P) / 2)
    // 切妻の屋根（45° のスロープ）。前後に 1 スタッドずつ張り出す
    gableRoof(g, w + 1, d + 2, 2, 'navy', top, (-d * P) / 2)
    stack(g, 1, 1, 2, 'dark', 16, -36, top + BR * 1.4)
    snowField(g, P, P, 16, top + BR * 3.4, -36, { t: 2.2, r: 3, inset: 0.2, wob: 0.6 })
    put(g, box(13, 28, 1.6, 0.4), mat('coral'), -8, 0, 0.6)
    put(g, new THREE.SphereGeometry(1, 10, 8), mat('mustard'), -4, 14, 1.8)
    windowPane(g, 14, 15, 14, 13)
    const s = sign(L.about.title, '', 30, 10, COL.navy, '#ffffff')
    s.position.set(0, top - 6, 2)
    g.add(s)
  })

  // WORKS: 工房。正面の窓に作品が並び、横の壁で歯車が回る
  const gears: THREE.Mesh[] = []
  building('works', -78, (g) => {
    const w = 14
    const d = 8
    stack(g, w, d, 1, 'dark', 0, (-d * P) / 2, 0, false)
    const top = stack(g, w, d, 4, 'light', 0, (-d * P) / 2, BR)
    put(g, blockGeo(w + 2, d + 2, 1), mat('teal'), 0, top, (-d * P) / 2)
    snowField(g, (w + 2) * P, (d + 2) * P, 0, top + PLATE, (-d * P) / 2, { t: 2.6, r: 1.6, inset: 2, wob: 3, lump: 0.06, gaps: 0.5 })
    put(g, box(w * P, 3.2, 10, 0.5), mat('teal'), 0, BR * 4.1, 4)
    input.workImages.slice(0, 3).forEach((src, i) => {
      const pic = picture(src, 30, 19, 'cover')
      pic.position.set((i - 1) * 36, BR * 1.6, 0.6)
      g.add(pic)
    })
    // 看板は屋根のスタッド（高さ 1.7）より上に浮かせ、後ろの 2 本の柱で支える
    const s = sign(L.works.title, '', 46, 14, COL.teal, '#ffffff')
    s.position.set(0, top + PLATE + 1.7 + 7 + 1.5, -6)
    s.rotation.x = -0.08
    g.add(s)
    put(g, box(4, 19, 4, 0.5), mat('dark'), -18, top + PLATE, -8.6)
    put(g, box(4, 19, 4, 0.5), mat('dark'), 18, top + PLATE, -8.6)
    for (const [gy, t, c] of [[BR * 3.2, 24, 'mustard'], [BR * 1.55, 8, 'coral']] as const) {
      const gear = put(g, gearGeometry(t), mat(c), (w * P) / 2 + 2, gy, -24)
      gear.rotation.order = 'YXZ'
      gear.rotation.y = Math.PI / 2
      gear.userData.t = t
      gears.push(gear)
    }
  })

  // CAREER: 階ごとに会社。下の階から古い会社、一番上が今の会社
  building('career', 22, (g) => {
    const w = 8
    const d = 7
    const tones: Col[] = ['mustard', 'coral', 'gray', 'teal', 'navy', 'white']
    let y = 0
    input.careerLogos.forEach((logo, i) => {
      put(g, blockGeo(w + 1, d + 1, 1, false), mat(tones[i % tones.length]), 0, y, (-d * P) / 2)
      y += PLATE
      y = stack(g, w, d, 3, 'white', 0, (-d * P) / 2, y, false)
      put(g, box(w * P - 22, BR * 1.4, 1.6, 0.2), glass, 10, y - BR * 2.3, 0.4)
      const pic = picture(logo, 14, 14, 'contain')
      pic.position.set(-21, y - BR * 2.5, 0.8)
      g.add(pic)
    })
    put(g, blockGeo(w + 1, d + 1, 1), mat('navy'), 0, y, (-d * P) / 2)
    stack(g, 2, 2, 1, 'dark', 12, -36, y + PLATE)
    snowField(g, (w + 1) * P, (d + 1) * P, 0, y + PLATE, (-d * P) / 2, { t: 2.6, r: 1.6, inset: 2, wob: 3, lump: 0.06, gaps: 0.5 })
    snowField(g, 2 * P, 2 * P, 12, y + PLATE + BR, -36, { t: 2.8, r: 5, inset: 0.4, wob: 1.6 })
    put(g, new THREE.CylinderGeometry(0.6, 0.6, 26, 8), mat('black'), -14, y + PLATE + 13, -40)
    put(g, new THREE.SphereGeometry(1.6, 12, 10), mat('coral'), -14, y + PLATE + 26, -40)
    const s = sign(L.career.title, '', 40, 12, '#ffffff', COL.navy)
    s.position.set(0, y + PLATE + 8, -4)
    g.add(s)
  })

  // OUTPUT: 図書館。白い柱の列と、マスタードの壁。柱の奥に本の山
  building('output', 116, (g) => {
    const w = 13
    const d = 7
    put(g, blockGeo(w + 1, d + 1, 1, false), mat('navy'), 0, 0, (-d * P) / 2)
    put(g, blockGeo(w, 2, 1, false), mat('navy'), 0, PLATE, -P)
    stack(g, w, 4, 4, 'mustard', 0, -5 * P, PLATE * 2, false)
    for (let i = 0; i < 5; i++) stack(g, 1, 1, 4, 'white', (i * 3 - 6) * P, -P * 0.5, PLATE * 2, false)
    const top = PLATE * 2 + BR * 4
    put(g, blockGeo(w + 1, d, 1, false), mat('white'), 0, top, (-d * P) / 2 + 2)
    // 切妻の屋根（33° のスロープ）。棟は前後（z）に通し、正面に三角の破風が見える
    const roof = new THREE.Group()
    roof.position.set(0, 0, (-d * P) / 2 + 2)
    roof.rotation.y = Math.PI / 2
    g.add(roof)
    gableRoof(roof, d, w + 1, 3, 'teal', top + PLATE, 0)
    const books: Col[] = ['coral', 'navy', 'teal', 'white', 'coral', 'dark']
    books.forEach((c, i) => put(g, blockGeo(2, 1, 1, i === books.length - 1), mat(c), -20 + (i % 2) * 2, PLATE * 2 + i * PLATE, -20))
    books.slice(0, 4).forEach((c, i) => put(g, blockGeo(2, 1, 1, i === 3), mat(c), 22, PLATE * 2 + i * PLATE, -22))
    const s = sign(L.output.title, '', 40, 11, '#ffffff', COL.navy)
    s.position.set(0, top - 9, 1.2)
    g.add(s)
  })

  // CONTACT: 郵便局と、通りのポスト
  building('contact', 202, (g) => {
    const w = 6
    const d = 5
    // 人形（約 42mm）より背を高くして、着いたときに人形の頭が看板に重ならないようにする
    const top = stack(g, w, d, 5, 'coral', 0, (-d * P) / 2)
    put(g, blockGeo(w + 1, d + 1, 1), mat('white'), 0, top, (-d * P) / 2)
    snowField(g, (w + 1) * P, (d + 1) * P, 0, top + PLATE, (-d * P) / 2, { t: 2.6, r: 1.6, inset: 2, wob: 0, lump: 0 })
    put(g, box(12, 24, 1.6, 0.4), mat('white'), -8, 0, 0.6)
    windowPane(g, 12, 12, 10, 12)
    windowPane(g, 0, 32, 30, 8)
    // 看板は屋根の前の縁より手前に立てる（屋根のスタッドに隠れないように）
    const s = sign(L.contact.title, '', 40, 11, '#ffffff', COL.coral)
    s.position.set(0, top + PLATE + 7.5, 6)
    g.add(s)
    // ポストは通りの向かい側（南の歩道）に置く。プロムナードに置くと、人形が歩く道とぶつかる
    const post = stack(g, 2, 2, 3, 'coral', -16, 66, 0)
    snowField(g, 2 * P, 2 * P, -16, post, 66, { t: 2.8, r: 5, inset: 0.4, wob: 1.6 })
    put(g, box(10, 1.2, 1, 0.3), mat('navy'), -16, post - 7, 66 + P + 0.2)
  })

  // 公園（木・ベンチ・街灯）。背の低いものだけにして、建物を隠さない
  const tree = (x: number, z: number, s: number) => {
    const g = new THREE.Group()
    put(g, new THREE.CylinderGeometry(2.2, 2.6, 16 * s, 10), mat('trunk'), 0, 8 * s, 0)
    for (let k = 0; k < 3; k++) put(g, new THREE.CylinderGeometry((9 - k * 2.6) * s, (11 - k * 2.6) * s, 8 * s, 18), mat('leaf'), 0, (16 + k * 7) * s, 0)
    if (winter) {
      // 枝の段ごとに、上のほうへ雪をかぶせる（下の縁は波打たせる）。てっぺんにはこんもり、根元には雪だまり
      for (let k = 0; k < 3; k++) {
        const rTop = (9 - k * 2.6) * s
        const rBot = (11 - k * 2.6) * s
        const coat = new THREE.CylinderGeometry(1, 1, 1, 36, 1, true)
        const pos = coat.getAttribute('position')
        for (let i = 0; i < pos.count; i++) {
          const a = Math.atan2(pos.getZ(i), pos.getX(i))
          // f: 段の上の縁から、どこまで雪が下りているか（0〜1）
          const f = pos.getY(i) > 0 ? 0 : 0.42 + 0.16 * Math.sin(a * 3 + k * 2 + x) + 0.08 * Math.sin(a * 7 + z)
          const r = rTop + (rBot - rTop) * f + 0.5
          pos.setXYZ(i, Math.cos(a) * r, 4 * s - 8 * s * f, Math.sin(a) * r)
        }
        coat.computeVertexNormals()
        disposers.push(() => coat.dispose())
        put(g, coat, snowMat, 0, (16 + k * 7) * s, 0)
      }
      snowDome(g, 3.8 * s + 0.5, 0.7, 0, 34 * s, 0)
      snowField(g, 32 * s, 32 * s, 0, 0, 0, { t: 3.2, r: 9, inset: 2, wob: 4, round: true })
    }
    g.position.set(x, 0, z)
    town.add(g)
    solids.push(g)
  }
  // スマホ（狭い画面）では、レバーと札を道の手前（4 ポッチ空けて）に寄せる（カメラが人形に寄るので、奥だと画面の下に隠れる）。
  // そのぶん西のベンチは右へずらし、台の手前に来る 2 本の木は置かない（銘板が隠れるので）
  const compact = host.clientWidth < 700
  const trees: [number, number, number][] = [[-210, 60, 1.1], ...(compact ? [] : ([[-150, 80, 0.9], [-110, 96, 1]] as [number, number, number][])), [86, 98, 1.2], [150, 64, 0.95], [210, 86, 1.05], [-110, -100, 1.2], [70, -100, 1], [150, -96, 0.9], [-225, -90, 1]]
  for (const [x, z, s] of trees) tree(x, z, s)
  for (let x = -200; x <= 200; x += 80) {
    solids.push(put(town, new THREE.CylinderGeometry(0.9, 1.2, 44, 8), mat('black'), x, 22, 30))
    put(town, new THREE.CylinderGeometry(3, 2, 4, 12), mat('white'), x, 46, 30)
    snowDome(town, 3.3, 0.6, x, 48, 30)
  }
  // ベンチ（動かせる）。4 × 1 スタッド。group の原点が足元の中心。下のレバーと札も、ここに足す
  type Prop = { id: string; group: THREE.Group; w: number; d: number; h: number; place: { x: number; z: number; rot: number } }
  const props: Prop[] = []
  const bench = (id: string, x: number, z: number) => {
    const group = new THREE.Group()
    put(group, blockGeo(4, 1, 1), mat('dark'), 0, 4, 0)
    stack(group, 1, 1, 1, 'dark', -12, 0, 0, false)
    stack(group, 1, 1, 1, 'dark', 12, 0, 0, false)
    snowField(group, 4 * P - 1, P - 1, 0, 4 + PLATE, 0, { t: 2.4, r: 3, inset: 0.2, wob: 0.8 })
    group.userData.prop = id
    town.add(group)
    const prop: Prop = { id, group, w: 4, d: 1, h: 4 + PLATE + 1.7, place: { x, z, rot: 0 } }
    props.push(prop)
    return prop
  }
  bench('bench-west', compact ? -48 : -120, 52)
  bench('bench-east', 112, 52)

  // ───────── 道の先（東の端の向こう）: 霧に薄れていく道と、まだ建っていない建物の輪郭、TO BE CONTINUED の道標 ─────────
  {
    const edge = (PW / 2) * P
    const ghost = (o: number) => new THREE.MeshBasicMaterial({ color: '#AEB7C1', transparent: true, opacity: o, depthWrite: false })
    // 道はプレートの外へ、だんだん薄くなりながら続く
    for (let i = 0; i < 6; i++)
      for (let j = -1; j <= 1; j++) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(2 * P - 0.3, 1.2, 2 * P - 0.3), ghost(Math.max(0, 0.45 - i * 0.075)))
        m.position.set(edge + P + i * 2 * P, -PLATE + 0.6, j * 2 * P)
        town.add(m)
      }
    // 建物の輪郭（線と、ごく薄い面）。遠いほど薄い
    const outline = (w: number, h: number, d: number, x: number, z: number, o: number) => {
      const geo = new THREE.BoxGeometry(w, h, d)
      geo.translate(0, h / 2 - PLATE, 0)
      const line = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: '#7C8894', transparent: true, opacity: o }))
      line.position.set(x, 0, z)
      const fill = new THREE.Mesh(geo, ghost(o * 0.22))
      fill.position.set(x, 0, z)
      town.add(line, fill)
    }
    outline(56, 64, 48, edge + 44, FRONT - 24, 0.55)
    outline(40, 104, 40, edge + 104, FRONT - 28, 0.32)
    outline(48, 44, 44, edge + 160, FRONT - 22, 0.16)
    // 道標: 道の東の端、手前の歩道に
    const post = new THREE.Group()
    post.position.set(edge - 16, 0, 64) // 人形の通り道（z = 0）と郵便局の前をふさがない、手前の角
    put(post, blockGeo(2, 2, 1), mat('dark'), 0, 0, 0)
    put(post, box(3, 40, 3, 0.5), mat('dark'), 0, PLATE, 0)
    const c = document.createElement('canvas')
    c.width = 640
    c.height = 170
    const ctx = c.getContext('2d')
    if (ctx) {
      ctx.fillStyle = '#F4F4F2'
      ctx.fillRect(0, 0, 640, 170)
      ctx.fillStyle = COL.navy
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      let px = 76
      ctx.font = `800 ${px}px ${fontFamily}`
      while (ctx.measureText('TO BE CONTINUED  →').width > 560) ctx.font = `800 ${(px -= 2)}px ${fontFamily}`
      ctx.fillText('TO BE CONTINUED  →', 320, 92)
    }
    const tex = new THREE.CanvasTexture(c)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 8
    const face = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5 })
    const side = mat('white')
    const board = new THREE.Mesh(new THREE.BoxGeometry(48, 12.75, 2), [side, side, side, side, face, side])
    board.position.set(10, PLATE + 32, 2.6)
    board.castShadow = true
    post.add(board)
    town.add(post)
    solids.push(post)
  }

  // ───────── 手前の歩道の看板（X・GitHub などへのリンク） ─────────
  // 2 × 4 の台に、4 × 4 の板を少し後ろへ倒して立てる。板の前の面にアイコンと名前を描く
  type Signpost = { group: THREE.Group; href: string; lift: number }
  const signposts: Signpost[] = []
  const drawSign = (link: TownInput['links'][number]) => {
    const c = document.createElement('canvas')
    c.width = c.height = 256
    const ctx = c.getContext('2d')
    const tex = new THREE.CanvasTexture(c)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 8
    if (!ctx) return tex
    const paint = (img?: HTMLImageElement) => {
      ctx.fillStyle = link.bg
      ctx.fillRect(0, 0, 256, 256)
      if (img) ctx.drawImage(img, 68, 34, 120, 120)
      ctx.fillStyle = link.fg
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.font = `800 30px ${fontFamily}`
      ctx.fillText(link.label, 128, 200, 228)
      tex.needsUpdate = true
      needsRender = true
    }
    paint()
    const img = new Image()
    // 読み込みは組み立てのあと（描画のループができてから）に終わるので、ここで描き直しを頼める
    img.onload = () => {
      paint(img)
      loop()
    }
    // 画像として読むには xmlns が要る（DOM から取った SVG には付いていないことがある）
    let svg = link.icon.replace(/currentColor/g, link.fg).replace(/\s(width|height)="[^"]*"/g, '')
    svg = svg.replace('<svg', `<svg width="120" height="120"${svg.includes('xmlns=') ? '' : ' xmlns="http://www.w3.org/2000/svg"'}`)
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
    return tex
  }
  input.links.forEach((link, i) => {
    const group = new THREE.Group()
    // ベースプレートのスタッドに合わせて置く。スタッドの中心は 8mm おきの 4mm 目なので、
    // 4 × 2 の台の中心は x・z とも 8 の倍数にする。間は 5 スタッド（40mm）
    group.position.set(-80 + i * 40, 0, 80)
    put(group, blockGeo(4, 2, 1), mat('dark'), 0, 0, 0)
    const board = new THREE.Group()
    board.position.set(0, PLATE, 0)
    board.rotation.x = -0.18
    group.add(board)
    put(board, box(4 * P - 0.4, 4 * P - 0.4, 3.2, 0.6), mat('white'), 0, 0, 0)
    const face = new THREE.Mesh(new THREE.PlaneGeometry(4 * P - 3, 4 * P - 3), new THREE.MeshBasicMaterial({ map: drawSign(link), toneMapped: false }))
    face.position.set(0, (4 * P - 0.4) / 2, 1.65)
    board.add(face)
    group.userData.href = link.href
    town.add(group)
    solids.push(group)
    signposts.push({ group, href: link.href, lift: 0 })
  })

  /** 台のブロックの前の面に、刷り込みのような小さな文字を貼る（操作盤の銘板） */
  const plateLabel = (parent: THREE.Object3D, text: string, w: number, z: number) => {
    const c = document.createElement('canvas')
    c.width = 512
    c.height = 96
    const ctx = c.getContext('2d')
    if (ctx) {
      ctx.fillStyle = 'rgba(255,255,255,0.88)'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.font = `700 54px "JetBrains Mono", ui-monospace, monospace`
      // 字間を空けて、銘板らしく
      const letters = text.split('')
      const gap = 10
      const widths = letters.map((l) => ctx.measureText(l).width)
      let x = (512 - (widths.reduce((a, b) => a + b, 0) + gap * (letters.length - 1))) / 2
      letters.forEach((l, i) => {
        ctx.fillText(l, x + widths[i] / 2, 50)
        x += widths[i] + gap
      })
    }
    const t = new THREE.CanvasTexture(c)
    t.colorSpace = THREE.SRGBColorSpace
    t.anisotropy = 8
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, (w * 96) / 512), new THREE.MeshBasicMaterial({ map: t, transparent: true, toneMapped: false }))
    m.position.set(0, BR / 2, z + 0.06)
    parent.add(m)
  }

  // ───────── 手前の左のレバー（ライト / ダークの切り替え） ─────────
  // 2 本の柱に軸が 2 本。レバー付きの 24 歯の歯車が、8 歯の歯車を 3 倍の角度で回し、白と紺の円板が半回転して今のモードを見せる
  const lever = (() => {
    const group = new THREE.Group()
    // 4 × 2 の台をベースプレートのスタッドに合わせて置く（幅も奥行きも偶数なので、中心は 8 の倍数）
    if (compact) group.position.set(-176, 0, 64) // 道の縁（z = 24）から 4 ポッチ空けた奥行き 2 の台
    else group.position.set(-168, 0, 120)
    group.userData.lever = true
    stack(group, 4, 2, 1, 'dark', 0, 0, 0, true)
    plateLabel(group, 'LIGHTS', 26, P)
    // 仕掛けは 0.6 倍の大きさにする（台はスタッドに合わせたいので縮めない）
    const SCALE = 0.6
    const rig = new THREE.Group()
    rig.scale.setScalar(SCALE)
    rig.position.set(-8 * SCALE, BR + 22 * SCALE, 0)
    group.add(rig)
    for (const px of [0, 16]) {
      put(rig, liftarmGeometry(4), mat('gray'), px, -22 - 2, -6).rotation.z = Math.PI / 2
      put(rig, axleGeometry(20), mat('black'), px, 0, 1)
    }
    const big = new THREE.Group()
    rig.add(big)
    put(big, gearGeometry(24), mat('gray'), 0, 0, 5).rotation.z = -toothCenter(24)
    const arm = put(big, liftarmGeometry(5), mat('black'), 0, 0, 9)
    arm.rotation.z = Math.PI / 2
    put(big, cylinderZ(4.4, 7), mat('coral'), 0, 32, 9)
    const small = new THREE.Group()
    small.position.x = 16
    rig.add(small)
    put(small, gearGeometry(8), mat('black'), 0, 0, 5).rotation.z = Math.PI - toothCenter(8) - Math.PI / 8
    const half = (c: Col, from: number) => put(small, new THREE.CylinderGeometry(8.5, 8.5, 2.4, 28, 1, false, from, Math.PI).rotateX(Math.PI / 2), mat(c), 0, 0, 10.5)
    half('white', 0)
    half('navy', Math.PI)
    town.add(group)
    return { group, big, small, angle: input.dark ? 0.5 : -0.5, goal: input.dark ? 0.5 : -0.5 }
  })()

  // ───────── レバーの右隣の札（言語の切り替え） ─────────
  // 2 本の柱に渡した軸に、表が EN・裏が JA の札。押すと半回転し、回り終えたら言語を切り替える
  const flip = (() => {
    const group = new THREE.Group()
    group.position.set(compact ? -136 : -128, 0, compact ? 64 : 120) // スマホではレバーの台との間を 1 ポッチ // 4 × 2 の台。スタッドに合わせて中心は 8 の倍数
    group.userData.flip = true
    stack(group, 4, 2, 1, 'dark', 0, 0, 0, true)
    plateLabel(group, 'LANGUAGE', 28, P)
    const SCALE = 0.6
    const rig = new THREE.Group()
    rig.scale.setScalar(SCALE)
    rig.position.set(0, BR, 0)
    group.add(rig)
    for (const x of [-20, 20]) {
      const post = put(rig, liftarmGeometry(4), mat('gray'), x, 2, 0)
      post.rotation.z = Math.PI / 2
      post.rotation.y = Math.PI / 2
    }
    put(rig, axleGeometry(44), mat('black'), 0, 26, 0).rotation.y = Math.PI / 2
    const card = new THREE.Group()
    card.position.set(0, 26, 0)
    rig.add(card)
    put(card, box(30, 22, 6, 1), mat('white'), 0, -11, 0)
    const face = (text: string, bg: string) => {
      const c = document.createElement('canvas')
      c.width = 256
      c.height = 180
      const ctx = c.getContext('2d')
      if (ctx) {
        ctx.fillStyle = bg
        ctx.fillRect(0, 0, 256, 180)
        ctx.fillStyle = '#ffffff'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.font = `800 96px ${fontFamily}`
        ctx.fillText(text, 128, 98)
      }
      const t = new THREE.CanvasTexture(c)
      t.colorSpace = THREE.SRGBColorSpace
      t.anisotropy = 8
      return new THREE.Mesh(new THREE.PlaneGeometry(27, 19), new THREE.MeshBasicMaterial({ map: t, toneMapped: false }))
    }
    const front = face('EN', COL.navy)
    front.position.z = 3.05
    const back = face('JA', COL.coral)
    back.position.z = -3.05
    back.rotation.x = Math.PI
    card.add(front, back)
    town.add(group)
    const a = input.lang === 'ja' ? Math.PI : 0
    return { group, card, angle: a, goal: a, from: a, t: 1, clicked: false }
  })()
  // レバーと札も、ベンチと同じく長押しで持ち上げて置き直せる（短く押すだけなら、いつもどおり切り替える）。足元は 4 × 2 の台
  for (const [id, group] of [['lever', lever.group], ['flip', flip.group]] as const) {
    const h = new THREE.Box3().setFromObject(group).getSize(new THREE.Vector3()).y
    props.push({ id, group, w: 4, d: 2, h, place: { x: group.position.x, z: group.position.z, rot: 0 } })
  }

  // ───────── 人形 ─────────
  const fig = new THREE.Group()
  const legL = new THREE.Group()
  const legR = new THREE.Group()
  const armL = new THREE.Group()
  const armR = new THREE.Group()
  {
    for (const [leg, side] of [[legL, -1], [legR, 1]] as const) {
      leg.position.set(side * 3.8, 13, 0)
      put(leg, box(7.2, 12, 6.4, 0.8), mat('navy'), 0, -12, 0.3)
      put(leg, box(7.2, 2.4, 8.4, 0.6), mat('navy'), 0, -12, 1.1)
      fig.add(leg)
    }
    put(fig, box(15.4, 2.6, 6.6, 0.5), mat('navy'), 0, 12.4, 0)
    const torso = new THREE.CylinderGeometry(6.4 / Math.SQRT2, 8.2 / Math.SQRT2, 12.6, 4, 1)
    torso.rotateY(Math.PI / 4)
    torso.scale(1.55, 1, 0.9)
    torso.translate(0, 21.3, 0)
    put(fig, torso, mat('teal'))
    put(fig, box(4.2, 2, 0.6, 0.2), mat('white'), 0, 24.6, 4.4)
    for (const [arm, side] of [[armL, -1], [armR, 1]] as const) {
      arm.position.set(side * 7.4, 26.2, 0)
      const a = put(arm, box(4.2, 11, 4.6, 1.2), mat('teal'), side * 1.2, -11, 0)
      a.rotation.z = side * 0.12
      put(arm, new THREE.CylinderGeometry(1.7, 1.7, 3.2, 12), mat('skin'), side * 2.2, -13.4, 0.6)
      fig.add(arm)
    }
    put(fig, new THREE.CylinderGeometry(2.6, 2.6, 1.6, 14), mat('skin'), 0, 27.6, 0)
    const head = new THREE.Group()
    head.position.y = 28.4
    fig.add(head)
    put(head, new THREE.CylinderGeometry(4.9, 4.9, 8.6, 28), mat('skin'), 0, 4.6, 0)
    for (const ex of [-1.8, 1.8]) put(head, new THREE.SphereGeometry(0.62, 10, 8), mat('black'), ex, 5.6, 4.7)
    const smile = new THREE.Mesh(new THREE.TorusGeometry(1.6, 0.28, 6, 14, Math.PI * 0.8), mat('black'))
    smile.rotation.z = Math.PI * 1.1
    smile.position.set(0, 3.7, 4.75)
    head.add(smile)
    put(head, new THREE.CylinderGeometry(5.3, 5.4, 3.2, 28), mat('coral'), 0, 9.3, 0)
    put(head, new THREE.SphereGeometry(5.3, 28, 10, 0, Math.PI * 2, 0, Math.PI / 2), mat('coral'), 0, 10.8, 0).scale.y = 0.45
    put(head, box(9, 0.9, 5, 0.3), mat('coral'), 0, 9.3, 5.2)
  }
  fig.position.set(input.reducedMotion ? -178 : -250, 0, input.reducedMotion ? 0 : 0)
  town.add(fig)

  // ───────── パネルを開いているあいだ、今いる建物と人形のほかを褪せさせる ─────────
  // 部品の材質は建物どうしで共有しているので、褪せさせるものだけ材質の写しに差し替え、その色を背景の色へ寄せる
  let focus: { group: THREE.Group } | null = null
  let dim = 0
  let dimGoal = 0
  const faded = new Map<THREE.Material, THREE.Material>()
  const bg = new THREE.Color()
  const fadedOf = (m: THREE.Material) => {
    let f = faded.get(m)
    if (!f) {
      f = m.clone()
      f.userData.orig = m
      faded.set(m, f)
    }
    return f
  }
  const inside = (o: THREE.Object3D, root: THREE.Object3D) => {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === root) return true
    return false
  }
  const applyDim = () => {
    const keep = (o: THREE.Object3D) => inside(o, fig) || (focus !== null && inside(o, focus.group))
    town.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh || inside(o, ghost)) return
      const swap = (m: THREE.Material) => {
        const orig = (m.userData.orig as THREE.Material | undefined) ?? m
        return dim > 0.001 && !keep(o) ? fadedOf(orig) : orig
      }
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material)
    })
    const k = 0.62 * dim
    for (const [orig, f] of faded) {
      const o = orig as THREE.MeshStandardMaterial
      const c = f as THREE.MeshStandardMaterial
      if (o.map) {
        // 画像は色を掛けても明るくできないので、透かして背景に溶かす
        c.transparent = true
        c.opacity = 1 - k
      } else if (o.color) c.color.copy(o.color).lerp(bg, k)
    }
    shadowMat.opacity = 0.14 * (1 - k)
  }

  // ───────── カメラ ─────────
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 3000)
  const view = { yaw: 0.42, pitch: 0.6, target: new THREE.Vector3(-90, 18, -24) }
  let vw = 1
  let vh = 1
  let panelOpen = false
  let panelWidth = 420
  let sheet = 0.56
  let zoom = 1
  const resize = () => {
    vw = host.clientWidth
    vh = host.clientHeight
    renderer.setSize(vw, vh, false)
    needsRender = true
    loop()
  }
  const narrow = () => vw < 700
  const placeCamera = () => {
    // 経歴のビルのパネルを開いているあいだは、4 階まで入るように少し引く
    const size = 230 * zoom
    const aspect = vw / vh
    camera.left = (-size * aspect) / 2
    camera.right = (size * aspect) / 2
    camera.top = size / 2
    camera.bottom = -size / 2
    const dir = new THREE.Vector3(Math.sin(view.yaw) * Math.cos(view.pitch), Math.sin(view.pitch), Math.cos(view.yaw) * Math.cos(view.pitch))
    const right = new THREE.Vector3(Math.cos(view.yaw), 0, -Math.sin(view.yaw))
    const t = view.target.clone()
    // パネルが開いているあいだは、人形がパネルに隠れないよう絵をずらす（広い画面は右に、スマホは下に出る）
    if (panelOpen && !narrow()) t.addScaledVector(right, (Math.min(panelWidth + 16, vw * 0.6) / vw) * size * aspect * 0.5)
    if (panelOpen && narrow()) t.y -= (size * sheet * 0.46) / Math.cos(view.pitch)
    camera.position.copy(t).addScaledVector(dir, 1000)
    camera.lookAt(t)
    camera.updateProjectionMatrix()
  }

  // ───────── 歩く ─────────
  const SPEED = 78
  let path: THREE.Vector3[] = []
  let goal: Building | null = null
  let walkT = 0
  let facing = 0
  let openOnArrive = true
  let beckon: { b: Building; next: number; left: number } | null = null // 入口を示すために、建物を何度か弾ませる

  // ───────── 人形の頭の右横の吹き出し（PC: W A S D で歩ける / タッチ: スワイプで歩ける） ─────────
  // 最初に建物の前に着いたら出し、パネルを開いているあいだは隠す。キー（タッチならスティック）で歩き始めたら消して、もう出さない。
  // 頭の上だと、最初に止まる場所で建物の看板に重なるので、右横に出す
  const touchWalk = matchMedia('(pointer: coarse)').matches
  const bubbleEl = input.bubble ?? null
  if (bubbleEl) bubbleEl.dataset.touch = String(touchWalk)
  let bubble: 'wait' | 'show' | 'gone' = 'wait'
  let bubbleAt = { x: NaN, y: NaN } // 前に置いた位置（px）。変わったときだけ書き換える
  const headSide = new THREE.Vector3()
  const dismissBubble = () => {
    bubble = 'gone'
  }
  /** 描いたあとに呼ぶ。人形の頭の右横（画面の右）に合わせ、出す・隠す・消すを data-state で伝える（見た目の移り変わりは CSS） */
  const placeBubble = () => {
    if (!bubbleEl) return
    const state = bubble === 'gone' ? 'gone' : bubble === 'show' && !panelOpen ? 'on' : 'off'
    if (bubbleEl.dataset.state !== state) bubbleEl.dataset.state = state
    // 頭の真ん中から、画面の右の向きへ頭の半径と少し
    fig.localToWorld(headSide.set(0, 33, 0))
    headSide.x += Math.cos(view.yaw) * 7
    headSide.z -= Math.sin(view.yaw) * 7
    headSide.project(camera)
    // 画面の右端からはみ出すときは、内側へ寄せる
    const x = Math.min(Math.round(((headSide.x + 1) / 2) * vw), vw - bubbleEl.offsetWidth - 4)
    const y = Math.round(((1 - headSide.y) / 2) * vh)
    if (x === bubbleAt.x && y === bubbleAt.y) return
    bubbleAt = { x, y }
    bubbleEl.style.left = `${x}px`
    bubbleEl.style.top = `${y}px`
  }

  const arrive = (b: Building) => {
    b.pop = 1
    if (bubble === 'wait') bubble = 'show'
    if (!openOnArrive) {
      // パネルは開かず、少し間をおいてもう 2 回弾ませる
      beckon = { b, next: clock + 1.1, left: 2 }
      facing = 0
      return
    }
    focus = b
    input.onArrive(b.id)
  }
  const goTo = (id: Section, opts?: { open?: boolean }) => {
    const b = buildings.find((x) => x.id === id)
    if (!b) return
    openOnArrive = opts?.open ?? true
    beckon = null
    input.onLeave(false)
    goal = b
    // すでにその建物の前にいるなら、歩かずにそのまま入る
    if (fig.position.distanceTo(b.door) < 1) {
      path = []
      goal = null
      facing = Math.PI
      arrive(b)
      loop()
      return
    }
    if (input.reducedMotion) {
      fig.position.copy(openOnArrive ? b.door : new THREE.Vector3(b.door.x, 0, 0))
      path = []
      goal = null
      facing = Math.PI
      arrive(b)
    } else {
      const from = fig.position
      const pts: THREE.Vector3[] = []
      // プロムナードの真ん中（z = 0）まで出て、横に歩き、建物の前へ
      if (Math.abs(from.z) > 2) pts.push(new THREE.Vector3(from.x, 0, 0))
      if (Math.abs(b.door.x - from.x) > 1) pts.push(new THREE.Vector3(b.door.x, 0, 0))
      // パネルを開かないときは、看板が人形に隠れないよう、建物の前の道の真ん中で止まる
      if (openOnArrive) pts.push(b.door.clone())
      else if (!pts.length) pts.push(new THREE.Vector3(b.door.x, 0, 0))
      path = pts
    }
    loop()
  }

  // ───────── 操作: 建物をクリックで向かう、ドラッグで回す。← → / A D で歩き、↑ / W / Enter で入り、↓ / S で道に戻る ─────────
  const ray = new THREE.Raycaster()
  const ndc = new THREE.Vector2()
  type Lever = typeof lever
  type Flip = typeof flip
  type Target = Building | Signpost | Prop | Lever | Flip
  let hover: Target | null = null
  const aim = (e: PointerEvent) => {
    const r = renderer.domElement.getBoundingClientRect()
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1)
    ray.setFromCamera(ndc, camera)
  }
  const pick = (e: PointerEvent): Target | null => {
    aim(e)
    const hit = ray.intersectObjects([...buildings.map((b) => b.group), ...signposts.map((s) => s.group), ...props.map((p) => p.group), lever.group, flip.group], true)[0]
    if (!hit) return null
    let o: THREE.Object3D | null = hit.object
    while (o && !o.userData.id && !o.userData.href && !o.userData.prop && !o.userData.lever && !o.userData.flip) o = o.parent
    if (o === lever.group) return lever
    if (o === flip.group) return flip
    return buildings.find((b) => b.group === o) ?? signposts.find((s) => s.group === o) ?? props.find((p) => p.group === o) ?? null
  }

  // ───────── 小物を動かす: 長押しで持ち上げ、スタッドに合わせた置き場所を白い枠で見せ、離すとカチッとはまる ─────────
  const sfx = new Sfx()
  const LIFT = 14 // 持ち上げたときの高さ
  const HOLD_MS = 380 // 長押しとみなす時間
  // 置ける範囲: 道（プロムナード）の手前の歩道。プロムナードの南の縁から、ベースプレートの手前の縁まで
  const AREA = { x0: (-PW / 2) * P, x1: (PW / 2) * P, z0: 24, z1: (PD / 2) * P }
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  const ghost = new THREE.Group()
  ghost.name = 'ghost'
  const ghostLine = new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95, depthTest: false })
  const ghostFill = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.18, depthWrite: false })
  ghost.renderOrder = 10
  ghost.visible = false
  town.add(ghost)
  let ghostKey = ''
  const footprintOf = (p: Prop, rot: number) => (rot % 2 === 0 ? { fw: p.w, fd: p.d } : { fw: p.d, fd: p.w })
  /** 足元の中心を、スタッドの格子に合わせる。スタッドは 8mm おきの 4mm 目なので、足元の左端（手前の端）は 8 の倍数 */
  const snap = (v: number, n: number) => Math.round((v - (n * P) / 2) / P) * P + (n * P) / 2
  type Rect = { x0: number; x1: number; z0: number; z1: number }
  let obstacles: Rect[] = []
  const rectOf = (p: Prop, place: { x: number; z: number; rot: number }): Rect => {
    const { fw, fd } = footprintOf(p, place.rot)
    return { x0: place.x - (fw * P) / 2, x1: place.x + (fw * P) / 2, z0: place.z - (fd * P) / 2, z1: place.z + (fd * P) / 2 }
  }
  const overlaps = (a: Rect, b: Rect) => a.x0 < b.x1 && b.x0 < a.x1 && a.z0 < b.z1 && b.z0 < a.z1
  const canPlace = (p: Prop, place: { x: number; z: number; rot: number }) => {
    const r = rectOf(p, place)
    if (r.x0 < AREA.x0 || r.x1 > AREA.x1 || r.z0 < AREA.z0 || r.z1 > AREA.z1) return false
    return !obstacles.some((o) => overlaps(r, o))
  }
  const collectObstacles = (except: Prop) => {
    obstacles = [
      ...solids.map((o) => new THREE.Box3().setFromObject(o)).map((b) => ({ x0: b.min.x + 0.5, x1: b.max.x - 0.5, z0: b.min.z + 0.5, z1: b.max.z - 0.5 })),
      ...props.filter((p) => p !== except).map((p) => rectOf(p, p.place)),
    ]
  }
  const showGhost = (p: Prop, place: { x: number; z: number; rot: number }, ok: boolean) => {
    const { fw, fd } = footprintOf(p, place.rot)
    const key = `${fw}x${fd}`
    if (key !== ghostKey) {
      ghost.clear()
      const geo = new THREE.BoxGeometry(fw * P - 0.2, p.h, fd * P - 0.2)
      geo.translate(0, p.h / 2, 0)
      const line = new THREE.LineSegments(new THREE.EdgesGeometry(geo), ghostLine)
      const fill = new THREE.Mesh(geo, ghostFill)
      line.renderOrder = fill.renderOrder = 10
      ghost.add(fill, line)
      ghostKey = key
    }
    ghost.position.set(place.x, 0, place.z)
    const c = ok ? '#ffffff' : '#ff4a3d'
    ghostLine.color.set(c)
    ghostFill.color.set(c)
    ghost.visible = true
  }
  // 長押しの待ち（押しているあいだ、ベンチがわずかに震える）・持っている小物・置く動き
  let pressing: { prop: Prop; timer: number; t: number } | null = null
  let held: { prop: Prop; target: { x: number; z: number; rot: number }; ok: boolean; from: { x: number; z: number; rot: number } } | null = null
  type Seat = { prop: Prop; from: THREE.Vector3; to: { x: number; z: number; rot: number }; t: number; move: number }
  let seating: Seat | null = null
  let jiggle = 0 // はまったときに街全体が小さく沈む
  const pan = (x: number) => Math.max(-1, Math.min(1, x / 240))

  const pickUp = (prop: Prop) => {
    pressing = null
    collectObstacles(prop)
    held = { prop, target: { ...prop.place }, ok: true, from: { ...prop.place } }
    sfx.pop(pan(prop.place.x))
    navigator.vibrate?.(10)
    hover = null
    el.style.cursor = 'grabbing'
    showGhost(prop, prop.place, true)
    loop()
  }
  const moveHeld = (e: PointerEvent) => {
    if (!held) return
    aim(e)
    const at = ray.ray.intersectPlane(ground, new THREE.Vector3())
    if (!at) return
    const { fw, fd } = footprintOf(held.prop, held.target.rot)
    const place = { x: snap(at.x, fw), z: snap(at.z, fd), rot: held.target.rot }
    if (place.x !== held.target.x || place.z !== held.target.z) {
      held.target = place
      held.ok = canPlace(held.prop, place)
    }
    showGhost(held.prop, held.target, held.ok)
    loop()
  }
  const turnHeld = () => {
    if (!held) return
    const rot = (held.target.rot + 1) % 2
    const { fw, fd } = footprintOf(held.prop, rot)
    held.target = { x: snap(held.target.x, fw), z: snap(held.target.z, fd), rot }
    held.ok = canPlace(held.prop, held.target)
    showGhost(held.prop, held.target, held.ok)
    sfx.turn(pan(held.target.x))
    loop()
  }
  const drop = () => {
    if (!held) return
    const { prop } = held
    // 置けない場所なら、ゴツンと鳴らして元の場所へ戻す
    const to = held.ok ? held.target : held.from
    if (!held.ok) sfx.bonk(pan(held.target.x))
    seating = { prop, from: prop.group.position.clone(), to, t: 0, move: held.ok ? 0.06 : 0.24 }
    held = null
    ghost.visible = false
    el.style.cursor = ''
    loop()
  }
  const stepProps = (dt: number) => {
    let moving = false
    if (pressing) {
      pressing.t += dt
      const g = pressing.prop.group
      g.rotation.z = Math.sin(pressing.t * 70) * 0.012 * Math.min(1, pressing.t * 6)
      moving = true
    }
    if (held) {
      const g = held.prop.group
      const goal = new THREE.Vector3(held.target.x, LIFT + Math.sin(clock * 3) * 0.6, held.target.z)
      g.position.lerp(goal, Math.min(1, dt * 18))
      let dr = (held.target.rot * Math.PI) / 2 - g.rotation.y
      dr = Math.atan2(Math.sin(dr), Math.cos(dr))
      g.rotation.y += dr * Math.min(1, dt * 16)
      g.rotation.z = 0
      g.rotation.x = 0.06
      moving = true
    }
    if (seating) {
      const s = seating
      s.t += dt
      const g = s.prop.group
      const u = Math.min(1, s.t / s.move)
      const ex = 1 - Math.pow(1 - u, 3)
      g.position.x = s.from.x + (s.to.x - s.from.x) * ex
      g.position.z = s.from.z + (s.to.z - s.from.z) * ex
      g.rotation.y = (s.to.rot * Math.PI) / 2
      g.rotation.x = 0.06 * (1 - u)
      const down = Math.min(1, Math.max(0, (s.t - s.move) / 0.12))
      g.position.y = (s.move > 0.1 ? LIFT : s.from.y) * (1 - down * down)
      if (down >= 1) {
        g.position.set(s.to.x, 0, s.to.z)
        g.rotation.set(0, (s.to.rot * Math.PI) / 2, 0)
        s.prop.place = { ...s.to }
        propStore.set(s.prop.id, s.prop.place)
        sfx.click(4, pan(s.to.x))
        navigator.vibrate?.(8)
        jiggle = 1
        seating = null
      }
      moving = true
    }
    if (jiggle > 0) {
      jiggle = Math.max(0, jiggle - dt / 0.22)
      town.position.y = -0.5 * Math.sin((1 - jiggle) * Math.PI) * jiggle
      moving = true
    }
    return moving
  }
  let drag: { x: number; y: number; moved: number } | null = null
  // タッチの端末（スマホ・タブレット）: 視点は動かさない。押した場所にスティック（ぷにコン）が出て、左右に倒した分だけ歩く。
  // 離すと一番近い建物の前の道で止まる。倒さずに離す（タップ）と、建物や看板を押したことになる。何も無い所なら目の前の建物に入る
  // （touchWalk は上の吹き出しのところで決めている）
  const STICK = 36 // つまみが動ける半径（px）
  let swipe: { x0: number; vel: number } | null = null
  const stickEl = input.stick ?? null
  const knobEl = stickEl?.firstElementChild as HTMLElement | null
  const showStick = (cx: number, cy: number, dx: number) => {
    if (!stickEl) return
    const r = host.getBoundingClientRect()
    stickEl.style.left = `${cx - r.left}px`
    stickEl.style.top = `${cy - r.top}px`
    stickEl.dataset.on = 'true'
    if (knobEl) knobEl.style.transform = `translateX(${dx}px)`
  }
  const hideStick = () => {
    if (!stickEl) return
    stickEl.dataset.on = 'false'
    if (knobEl) knobEl.style.transform = ''
  }
  let snapTo: Building | null = null
  const nearest = (x: number) => buildings.reduce((a, b) => (Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a))
  const el = renderer.domElement
  const onDown = (e: PointerEvent) => {
    sfx.unlock()
    drag = { x: e.clientX, y: e.clientY, moved: 0 }
    el.setPointerCapture(e.pointerId)
    if (touchWalk) {
      swipe = { x0: e.clientX, vel: 0 }
      if (stickEl) stickEl.dataset.y = String(e.clientY)
      showStick(e.clientX, e.clientY, 0)
    }
    // 小物（ベンチ・レバー・札）の上で押したら、長押しを待つ（動かす前に指を動かしたら、いつもどおり街を回す。
    // 長押しにならずに離したら、レバーと札はいつもどおり切り替える）
    const t = pick(e)
    const prop = t ? props.find((p) => p.group === t.group) : undefined
    if (prop && !seating && !input.reducedMotion) {
      pressing = { prop, timer: window.setTimeout(() => pickUp(prop), HOLD_MS), t: 0 }
      loop()
    }
  }
  const cancelPress = () => {
    if (!pressing) return
    window.clearTimeout(pressing.timer)
    pressing.prop.group.rotation.z = 0
    pressing = null
  }
  const onMove = (e: PointerEvent) => {
    if (held) {
      moveHeld(e)
      return
    }
    if (drag) {
      const dx = e.clientX - drag.x
      const dy = e.clientY - drag.y
      drag.moved += Math.abs(dx) + Math.abs(dy)
      drag.x = e.clientX
      drag.y = e.clientY
      if (touchWalk && swipe) {
        // スティックを倒した量（左右だけ）で歩く速さが決まる。大きく倒すと速い
        const off = Math.max(-STICK, Math.min(STICK, e.clientX - swipe.x0))
        swipe.vel = Math.abs(off) < 6 ? 0 : (off / STICK) * SPEED * 1.4
        if (swipe.vel !== 0) dismissBubble()
        if (swipe.vel !== 0 && (path.length || goal || snapTo || panelOpen)) {
          // 歩き出す: パネルを閉じ、建物の前からは道へ
          goal = null
          path = []
          snapTo = null
          beckon = null
          input.onLeave(true)
        }
        if (Math.abs(e.clientX - swipe.x0) > 6) cancelPress()
        showStick(swipe.x0, Number(stickEl?.dataset.y ?? e.clientY), off)
        loop()
        return
      }
      if (drag.moved > 6) {
        cancelPress()
        view.yaw = Math.min(1.25, Math.max(-1.25, view.yaw - dx * 0.006))
        view.pitch = Math.min(1.2, Math.max(0.3, view.pitch + dy * 0.004))
        el.classList.replace('cursor-grab', 'cursor-grabbing')
        loop()
      }
      return
    }
    const b = pick(e)
    if (b !== hover) {
      hover = b
      el.style.cursor = b ? ('place' in b ? 'grab' : 'pointer') : ''
      loop()
    }
  }
  const onUp = (e: PointerEvent) => {
    const click = drag && drag.moved <= 6
    drag = null
    if (swipe) {
      const walked = Math.abs(fig.position.z) < 0.5 // 道の上にいる（建物の前に入っていない）
      swipe = null
      hideStick()
      if (!click && walked && !path.length && !goal) {
        // 一番近い建物の前の道で止まる（入らない）
        const b = nearest(fig.position.x)
        snapTo = b
        path = [new THREE.Vector3(b.x, 0, 0)]
        loop()
        return
      }
      if (!click) return
    }
    cancelPress()
    if (held) {
      drop()
      return
    }
    el.classList.replace('cursor-grabbing', 'cursor-grab')
    if (!click) return
    const b = pick(e)
    // レバー: ライト / ダークを入れ替える（パネルは開いたまま）
    // 札: 押したらすぐ言語を切り替え始め、そのあいだに半回転する（パネルは開いたまま）
    if (b === flip) {
      if (flip.t < 1) return
      flip.from = flip.angle
      flip.goal = flip.goal === 0 ? Math.PI : 0
      flip.t = 0
      flip.clicked = true
      sfx.turn(pan(flip.group.position.x))
      input.onToggleLang()
      loop()
      return
    }
    if (b === lever) {
      flipLever()
      input.onToggleTheme()
      return
    }
    // パネルを開いているとき、ほかの建物と看板以外（地面・今いる建物・ベンチ）を押したら、パネルを閉じて道に戻る
    if (panelOpen && (!b || 'place' in b || (!('href' in b) && b === focus))) {
      toStreet()
      return
    }
    // タッチ: 何も無い所をタップしたら、目の前の建物に入る
    if (touchWalk && !b && !panelOpen) {
      const n = nearest(fig.position.x)
      if (Math.abs(n.x - fig.position.x) < 40) goTo(n.id)
      return
    }
    if (!b || 'place' in b || b === lever || b === flip) return
    if ('href' in b) input.onLink(b.href)
    else if ('id' in b) goTo(b.id)
  }
  /** レバーを反対側へ倒す。カチッと鳴らす */
  function flipLever() {
    lever.goal = -lever.goal
    sfx.click(3, pan(lever.group.position.x))
    loop()
  }
  /** 建物の前から、プロムナードの真ん中へ戻る（パネルは閉じる） */
  function toStreet() {
    goal = null
    input.onLeave(true)
    path = Math.abs(fig.position.z) > 0.5 ? [new THREE.Vector3(fig.position.x, 0, 0)] : []
    if (input.reducedMotion && path.length) {
      fig.position.z = 0
      path = []
    }
    facing = 0
    loop()
  }
  const onLeaveCanvas = () => {
    if (swipe) return
    hover = null
    loop()
  }
  el.addEventListener('pointerdown', onDown)
  el.addEventListener('pointermove', onMove)
  el.addEventListener('pointerup', onUp)
  el.addEventListener('pointerleave', onLeaveCanvas)
  el.addEventListener('pointercancel', onUp)
  // 持っているあいだ、右クリックで 90° 回す
  const onContext = (e: MouseEvent) => {
    if (!held) return
    e.preventDefault()
    turnHeld()
  }
  el.addEventListener('contextmenu', onContext)
  disposers.push(() => {
    el.removeEventListener('pointerdown', onDown)
    el.removeEventListener('pointermove', onMove)
    el.removeEventListener('pointerup', onUp)
    el.removeEventListener('pointerleave', onLeaveCanvas)
    el.removeEventListener('pointercancel', onUp)
    el.removeEventListener('contextmenu', onContext)
    cancelPress()
  })
  const keys = new Set<string>()
  /** W A S D を矢印キーにそろえる（キーの位置で見るので、配列や IME に左右されない） */
  const WASD: Record<string, string> = { KeyW: 'ArrowUp', KeyA: 'ArrowLeft', KeyS: 'ArrowDown', KeyD: 'ArrowRight' }
  const keyOf = (e: KeyboardEvent) => (e.isComposing ? '' : (WASD[e.code] ?? e.key))
  const onKeyDown = (e: KeyboardEvent) => {
    // キーはページ全体で受ける（パネルの ✕ や上のボタンを押した直後も歩けるように）。
    // ただしパネルの中（スクロールに矢印を使う）と、文字を打つ場所では受けない
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const at = e.target instanceof Element ? e.target : null
    if (at?.closest('aside, input, textarea, select, [contenteditable="true"]')) return
    // ボタンやリンクの上の Enter は、そのボタンを押すほうを優先する
    if (e.key === 'Enter' && at?.closest('button, a')) return
    // 小物を持っているあいだ: R で回す、Esc で元の場所へ戻す
    if (held) {
      if (e.key === 'r' || e.key === 'R') turnHeld()
      if (e.key === 'Escape') {
        held.ok = false
        drop()
      }
      e.preventDefault()
      return
    }
    const key = keyOf(e)
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      dismissBubble()
      keys.add(key)
      path = []
      goal = null
      input.onLeave(true)
      e.preventDefault()
      loop()
    } else if (key === 'ArrowDown') {
      e.preventDefault()
      dismissBubble()
      toStreet()
    } else if (key === 'Enter' || key === 'ArrowUp') {
      const near = buildings.reduce((a, b) => (Math.abs(b.x - fig.position.x) < Math.abs(a.x - fig.position.x) ? b : a))
      if (Math.abs(near.x - fig.position.x) < 50) {
        e.preventDefault()
        dismissBubble()
        goTo(near.id)
      }
    }
  }
  const onKeyUp = (e: KeyboardEvent) => keys.delete(keyOf(e))
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  disposers.push(() => {
    window.removeEventListener('keydown', onKeyDown)
    window.removeEventListener('keyup', onKeyUp)
  })

  // ───────── 描画: 画面に見えているあいだだけ（工房の歯車がいつも回っている） ─────────
  let raf = 0
  let last = 0
  let lastNear: Section | null = null
  let clock = 0
  let visible = true
  let readySent = false
  function loop() {
    cancelAnimationFrame(raf)
    raf = requestAnimationFrame(frame)
  }
  function frame(now: number) {
    if (document.hidden) {
      last = 0
      return
    }
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016
    last = now
    clock += dt
    let moving = false

    let vx = 0
    let vz = 0
    if (swipe && swipe.vel !== 0) {
      // スティックを倒しているあいだ歩く
      fig.position.z += (0 - fig.position.z) * Math.min(1, dt * 8)
      fig.position.x = Math.min(232, Math.max(-230, fig.position.x + swipe.vel * dt))
      vx = Math.sign(swipe.vel)
    } else if (keys.size) {
      fig.position.z += (0 - fig.position.z) * Math.min(1, dt * 8)
      vx = (keys.has('ArrowRight') ? 1 : 0) - (keys.has('ArrowLeft') ? 1 : 0)
      fig.position.x = Math.min(232, Math.max(-230, fig.position.x + vx * SPEED * dt))
    } else if (path.length) {
      const to = path[0]
      const d = to.clone().sub(fig.position)
      const len = d.length()
      const stepLen = SPEED * dt
      if (len <= stepLen) {
        fig.position.copy(to)
        path.shift()
        if (!path.length && goal) {
          arrive(goal)
          goal = null
        } else if (!path.length && snapTo) {
          // スワイプで歩いて止まった: 建物を 1 回弾ませ、こちらを向く
          snapTo.pop = 1
          snapTo = null
          facing = 0
        }
      } else {
        fig.position.addScaledVector(d, stepLen / len)
        vx = d.x / len
        vz = d.z / len
      }
    }
    if (vx !== 0 || vz !== 0) {
      facing = Math.atan2(vx, vz)
      walkT += dt * 11
      moving = true
    } else {
      walkT += (Math.round(walkT / Math.PI) * Math.PI - walkT) * Math.min(1, dt * 12)
      // 着いたら建物のほうを向く
      if (panelOpen) facing = Math.PI
    }
    if (input.onNear) {
      const n = nearest(fig.position.x).id
      if (n !== lastNear) {
        lastNear = n
        input.onNear(n)
      }
    }
    let dy = facing - fig.rotation.y
    dy = Math.atan2(Math.sin(dy), Math.cos(dy))
    fig.rotation.y += dy * Math.min(1, dt * 12)
    const swing = Math.sin(walkT) * 0.65
    legL.rotation.x = swing
    legR.rotation.x = -swing
    armL.rotation.x = -swing * 0.8
    armR.rotation.x = swing * 0.8
    fig.position.y = Math.abs(Math.sin(walkT)) * 1.2
    if (Math.abs(dy) > 0.002 || Math.abs(Math.sin(walkT)) > 0.01) moving = true

    if (beckon && clock >= beckon.next && !input.reducedMotion) {
      beckon.b.pop = 1
      beckon.left--
      beckon.next = clock + 1.1
      if (beckon.left <= 0) beckon = null
    }
    if (beckon) moving = true
    // 建物: 着いたときの弾みと、カーソルを乗せたときの持ち上がり
    for (const b of buildings) {
      b.pop = Math.max(0, b.pop - dt * 2.2)
      const y = (b === hover ? 1.6 : 0) + Math.sin((1 - b.pop) * Math.PI) * b.pop * 4
      b.group.position.y += (y - b.group.position.y) * Math.min(1, dt * 14)
      if (Math.abs(y - b.group.position.y) > 0.01 || b.pop > 0) moving = true
    }
    if (stepProps(dt)) moving = true
    if (Math.abs(dimGoal - dim) > 0.001) {
      dim += (dimGoal - dim) * Math.min(1, dt * (input.reducedMotion ? 60 : 6))
      if (Math.abs(dimGoal - dim) <= 0.001) dim = dimGoal
      applyDim()
      moving = true
    }
    // 看板: カーソルを乗せると少し持ち上がる
    // 札: 0.35 秒で半回転する（少し行き過ぎて戻る）。止まったらカチッと鳴らす
    if (flip.t < 1) {
      flip.t = input.reducedMotion ? 1 : Math.min(1, flip.t + dt / 0.35)
      const u = flip.t
      const back = 1 + 2.2 * Math.pow(u - 1, 3) + 1.2 * Math.pow(u - 1, 2) // 行き過ぎてから戻る
      flip.angle = flip.from + (flip.goal - flip.from) * back
      if (flip.t >= 1) {
        flip.angle = flip.goal
        if (flip.clicked) sfx.click(2, pan(flip.group.position.x))
        flip.clicked = false
      }
      moving = true
    }
    flip.card.rotation.x = flip.angle
    // レバー: 倒れる向きへ回る（台は動かさない）。小さい歯車は逆向きに 3 倍回る
    {
      const d = lever.goal - lever.angle
      lever.angle += d * Math.min(1, dt * (input.reducedMotion ? 60 : 9))
      if (Math.abs(d) < 0.0005) lever.angle = lever.goal
      lever.big.rotation.z = -lever.angle
      lever.small.rotation.z = 3 * lever.angle + Math.PI / 2
      if (Math.abs(d) >= 0.0005) moving = true
    }
    for (const sp of signposts) {
      const goal = sp === hover ? 3 : 0
      sp.lift += (goal - sp.lift) * Math.min(1, dt * 14)
      sp.group.position.y = sp.lift
      if (Math.abs(goal - sp.lift) > 0.01) moving = true
    }
    if (!input.reducedMotion) for (const g of gears) g.rotation.z = ((clock * 6) / (g.userData.t as number)) * (g.userData.t === 8 ? -1 : 1)

    // カメラは人形を追いかける（広い画面では、街の真ん中との間。パネルが開いたら人形と建物を真ん中に）
    // 東の端まで歩いたら、道の先（霧の向こう）が見えるように、さらに右へ寄せる
    const east = Math.max(0, fig.position.x - 150) * 0.9
    const want = new THREE.Vector3(narrow() || panelOpen ? fig.position.x : fig.position.x * 0.55 + east, 18, narrow() ? -10 : -24)
    // 経歴のビル（4 階建て）の前を通るとき・パネルを開いているときは引いて、ビルの真ん中の高さを見る。
    // 前を通るときは、ビルに近いほど強く引く（少し離れると元に戻る）
    const career = buildings.find((b) => b.id === 'career')
    const otherPanel = panelOpen && focus?.group.userData.id !== 'career'
    const tall = !career || otherPanel ? 0 : panelOpen ? 1 : clamp01(1 - (Math.abs(fig.position.x - career.x) - 30) / 60)
    const zoomGoal = 1 + (narrow() ? 0.65 : 0.3) * tall
    zoom += (zoomGoal - zoom) * (input.reducedMotion ? 1 : Math.min(1, dt * 4))
    if (Math.abs(zoomGoal - zoom) > 0.002) moving = true
    want.y += (narrow() ? 46 : 34) * tall
    view.target.lerp(want, input.reducedMotion ? 1 : Math.min(1, dt * 3))
    if (view.target.distanceTo(want) > 0.2) moving = true
    stepSnow(dt)
    placeCamera()
    renderer.render(scene, camera)
    placeBubble()
    needsRender = false
    if (!readySent) {
      readySent = true
      input.onReady()
    }
    if (moving || (visible && !input.reducedMotion) || needsRender) raf = requestAnimationFrame(frame)
    else last = 0
  }
  // 前に動かした小物は、その場所から（ページの中だけで覚えている）
  for (const p of props) {
    const saved = propStore.get(p.id)
    if (!saved) continue
    collectObstacles(p)
    if (!canPlace(p, saved)) continue
    p.place = { ...saved }
    p.group.position.set(saved.x, 0, saved.z)
    p.group.rotation.y = (saved.rot * Math.PI) / 2
  }
  for (const p of props) p.group.position.set(p.place.x, 0, p.place.z)

  const ro = new ResizeObserver(resize)
  ro.observe(host)
  const io = new IntersectionObserver(([e]) => {
    visible = e.isIntersecting
    if (visible) loop()
  })
  io.observe(host)
  document.addEventListener('visibilitychange', loop)
  disposers.push(() => {
    ro.disconnect()
    io.disconnect()
    document.removeEventListener('visibilitychange', loop)
  })
  resize()

  return {
    goTo,
    setLang(lang) {
      const goal = lang === 'ja' ? Math.PI : 0
      // 札から切り替えたときは、すでにその向きへ回っている
      if (goal === flip.goal) return
      flip.from = flip.angle
      flip.goal = goal
      flip.t = 0
      flip.clicked = false
      loop()
    },
    setDark(dark) {
      const goal = dark ? 0.5 : -0.5
      if (goal === lever.goal) return
      lever.goal = goal
      loop()
    },
    setPanelOpen(open, width, sheetFrac) {
      panelOpen = open
      if (sheetFrac) sheet = sheetFrac
      if (input.focusDim) {
        const g = getComputedStyle(document.documentElement).getPropertyValue('--ground').trim().split(/\s+/).map(Number)
        if (g.length === 3) bg.setRGB(g[0] / 255, g[1] / 255, g[2] / 255, THREE.SRGBColorSpace)
        dimGoal = open ? 1 : 0
      }
      if (width) panelWidth = width
      loop()
    },
    dispose() {
      cancelAnimationFrame(raf)
      for (const d of disposers) d()
      for (const m of mats.values()) m.dispose()
      for (const g of geoCache.values()) g.dispose()
      pmrem.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      renderer.domElement.remove()
    },
  }
}
