/**
 * voxcraft-sim `.history` reader. See section 6.1 of
 * https://github.com/bldrs-ai/Share/blob/main/design/new/city-models.md
 * (instanceTrack).
 *
 * Lines read:
 *   {{{setting}}}<rescale>0.001</rescale>
 *   {{{setting}}}<matcolor><id>1</id><r>..</r><g>..</g><b>..</b><a>..</a></matcolor>
 *   {{{setting}}}<voxel_size>0.016667</voxel_size>
 *   <<<Step12 Time:0.0123>>>rec;rec;...<<<>>>
 * Any other line (console output, ANSI colour codes, blanks) is skipped.
 *
 * A record has 15 comma-separated fields:
 *   0-2 position, 3 angle (degrees), 4-6 rotation axis, 7-9 nnn corner,
 *   10-12 ppp corner, 13 material id, 14 local signal.
 * Positions and corners are multiplied by `rescale` to give metres. Scale per
 * axis is (ppp - nnn) * rescale / voxel_size. Rotation is [ax, ay, az, angle]
 * with the angle in radians; a zero axis (an unrotated voxel) becomes
 * [0, 0, 1, 0]. Frames are timed by `Time`, not the step number. The optional
 * '|' link section after the records is ignored.
 */

const SETTING = '{{{setting}}}'

/**
 * @typedef {object} HistorySettings
 * @property {number} rescale metres per file unit (default 1 if absent)
 * @property {number|null} voxelSize metres, the rest edge length
 * @property {Record<number, number[]>} matColors material id -> [r, g, b, a]
 */

/**
 * Incremental parser: push lines one at a time. Memory stays flat if you
 * pass `onFrame` and `keepFrames: false`.
 */
export class HistoryParser {
  /**
   * @param {{onFrame?: (frame: object) => void, keepFrames?: boolean}} [opts]
   */
  constructor(opts = {}) {
    this.onFrame = opts.onFrame
    this.keepFrames = opts.keepFrames !== false
    /** @type {HistorySettings} */
    this.settings = {rescale: 1, voxelSize: null, matColors: {}}
    this.frames = []
    this.lineNo = 0
    this.frameCount = 0
  }

  /** @param {string} line */
  pushLine(line) {
    this.lineNo++
    const s = line.replace(/\r$/, '')
    if (s.startsWith('<<<Step')) {
      this.#frame(s)
    } else if (s.startsWith(SETTING)) {
      this.#setting(s.slice(SETTING.length))
    }
    // anything else: console noise
  }

  #setting(s) {
    let m
    if ((m = /^<rescale>([^<]*)<\/rescale>/.exec(s))) {
      this.settings.rescale = this.#num(m[1], 'rescale')
    } else if ((m = /^<voxel_size>([^<]*)<\/voxel_size>/.exec(s))) {
      this.settings.voxelSize = this.#num(m[1], 'voxel_size')
    } else if (s.startsWith('<matcolor>')) {
      const f = (tag) => {
        const t = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(s)
        if (!t) {
          throw new Error(`history line ${this.lineNo}: matcolor has no <${tag}>`)
        }
        return this.#num(t[1], tag)
      }
      this.settings.matColors[f('id')] = [f('r'), f('g'), f('b'), f('a')]
    }
  }

  #num(str, what) {
    const v = Number(str)
    if (!Number.isFinite(v)) {
      throw new Error(`history line ${this.lineNo}: ${what} is not a number: '${str}'`)
    }
    return v
  }

  #frame(s) {
    const head = /^<<<Step(\d+)\s+Time:([^>]*)>>>/.exec(s)
    if (!head) {
      throw new Error(`history line ${this.lineNo}: malformed frame header`)
    }
    const time = this.#num(head[2], 'Time')
    let body = s.slice(head[0].length)
    const end = body.indexOf('<<<>>>')
    if (end >= 0) {
      body = body.slice(0, end)
    }
    const bar = body.indexOf('|')
    if (bar >= 0) {
      body = body.slice(0, bar)
    }
    const {rescale, voxelSize} = this.settings
    if (!voxelSize) {
      throw new Error(`history line ${this.lineNo}: frame before a <voxel_size> setting`)
    }
    const recs = body.split(';')
    if (recs.length && recs[recs.length - 1].trim() === '') {
      recs.pop()
    }
    const n = recs.length
    const position = new Float32Array(n * 3)
    const rotation = new Float32Array(n * 4)
    const scale = new Float32Array(n * 3)
    const mats = new Uint16Array(n)
    let maxMat = 0
    const k = rescale / voxelSize
    const DEG = Math.PI / 180
    for (let r = 0; r < n; r++) {
      const f = recs[r].split(',')
      // a trailing comma leaves an empty 16th field
      if (f.length < 15 || (f.length > 15 && f.slice(15).some((x) => x.trim() !== ''))) {
        throw new Error(`history line ${this.lineNo}: record ${r} has ${f.length} fields, expected 15`)
      }
      const v = new Float64Array(15)
      for (let i = 0; i < 15; i++) {
        v[i] = Number(f[i])
      }
      position[r * 3] = v[0] * rescale
      position[r * 3 + 1] = v[1] * rescale
      position[r * 3 + 2] = v[2] * rescale
      const ax = v[4]
      const ay = v[5]
      const az = v[6]
      const al = Math.hypot(ax, ay, az)
      if (al > 0) {
        rotation[r * 4] = ax / al
        rotation[r * 4 + 1] = ay / al
        rotation[r * 4 + 2] = az / al
        rotation[r * 4 + 3] = v[3] * DEG
      } else {
        rotation[r * 4 + 2] = 1
      }
      scale[r * 3] = (v[10] - v[7]) * k
      scale[r * 3 + 1] = (v[11] - v[8]) * k
      scale[r * 3 + 2] = (v[12] - v[9]) * k
      mats[r] = v[13]
      if (v[13] > maxMat) {
        maxMat = v[13]
      }
    }
    const frame = {
      time,
      materials: maxMat < 256 ? Uint8Array.from(mats) : mats,
      position,
      rotation,
      scale,
    }
    this.frameCount++
    if (this.onFrame) {
      this.onFrame(frame)
    }
    if (this.keepFrames) {
      this.frames.push(frame)
    }
  }

  /** @return {{settings: HistorySettings, instanceTrack: {frames: object[]}}} */
  finish() {
    return {settings: this.settings, instanceTrack: {frames: this.frames}}
  }
}

/**
 * Parse a whole history text.
 * @param {string} text
 * @return {{settings: HistorySettings, instanceTrack: {frames: object[]}}}
 */
export function parseHistory(text) {
  const p = new HistoryParser()
  let start = 0
  for (;;) {
    const nl = text.indexOf('\n', start)
    if (nl < 0) {
      p.pushLine(text.slice(start))
      break
    }
    p.pushLine(text.slice(start, nl))
    start = nl + 1
  }
  return p.finish()
}

/**
 * Parse from an (async) iterable of text chunks, e.g. a Node read stream
 * decoded as utf8 or `response.body.pipeThrough(new TextDecoderStream())`.
 * Chunks may split lines anywhere.
 * @param {AsyncIterable<string>|Iterable<string>} chunks
 * @param {ConstructorParameters<typeof HistoryParser>[0]} [opts]
 */
export async function parseHistoryStream(chunks, opts) {
  const p = new HistoryParser(opts)
  let rest = ''
  for await (const chunk of chunks) {
    rest += chunk
    let nl
    while ((nl = rest.indexOf('\n')) >= 0) {
      p.pushLine(rest.slice(0, nl))
      rest = rest.slice(nl + 1)
    }
  }
  if (rest) {
    p.pushLine(rest)
  }
  return p.finish()
}
