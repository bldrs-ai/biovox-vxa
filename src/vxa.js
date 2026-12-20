import {validateGrid} from '@bldrs-ai/voxgrid'
import {parseXml, child, childrenNamed, descendant} from './xml.js'

/**
 * Parse a Voxelyze/VoxCad `.vxa` document into a voxgrid grid.
 *
 * - `Lattice_Dim` (metres) becomes an isotropic pitch in the placement
 *   matrix, with the cell-centre convention: index (i,j,k) maps to
 *   `((i + 0.5) d, (j + 0.5) d, (k + 0.5) d)`. `X/Y/Z_Dim_Adj` and the HCP
 *   line/layer offsets are not applied (they are read into `meta.lattice`).
 * - dims `[X_Voxels, Y_Voxels, Z_Voxels]`, axes `['x','y','z']`, so a voxel
 *   at (x, y, z) is cell `(x * Y + y) * Z + z`.
 * - Palette materials are remapped to ids 1..n in file order; the file's id
 *   is `sourceCode`. CTE and Cilia are kept in `material.bio = {cte, cilia}`.
 * - `PhaseOffset` layers become the cell scalar `phaseOffset`.
 *
 * Source layer order is UNVERIFIED. VXA stores one string per z layer of
 * X*Y entries; this reader assumes x runs fastest (`idx = x + y*X`).
 * x-fastest is verified against VoxCad (CVXC_Structure::GetIndex: x + X*y + X*Y*z). `options.layerOrder = 'y-fastest'` remains only as an escape hatch.
 *
 * Compression: ASCII_READABLE (one digit per voxel) and BASE64 (one byte per
 * voxel) are read. ZLIB is rejected (not implemented in v0).
 *
 * @param {string} xml
 * @param {{layerOrder?: 'x-fastest'|'y-fastest', validate?: boolean}} [options]
 * @return {import('@bldrs-ai/voxgrid').Grid}
 */
export function parseVxa(xml, options = {}) {
  const layerOrder = options.layerOrder || 'x-fastest'
  if (layerOrder !== 'x-fastest' && layerOrder !== 'y-fastest') {
    throw new Error(`parseVxa: unknown layerOrder '${layerOrder}'`)
  }
  const doc = parseXml(xml)
  if (doc.name !== 'VXA') {
    throw new Error(`parseVxa: root element is <${doc.name}>, expected <VXA>`)
  }
  const vxc = child(doc, 'VXC')
  if (!vxc) {
    throw new Error('parseVxa: no <VXC> element')
  }

  // lattice
  const lattice = child(vxc, 'Lattice')
  const num = (parent, name, dflt) => {
    const e = parent && child(parent, name)
    if (!e) {
      return dflt
    }
    const v = Number(e.text.trim())
    if (!Number.isFinite(v)) {
      throw new Error(`parseVxa: <${name}> is not a number: '${e.text.trim()}'`)
    }
    return v
  }
  const d = num(lattice, 'Lattice_Dim', undefined)
  if (!(d > 0)) {
    throw new Error('parseVxa: <Lattice_Dim> missing or not positive')
  }

  // structure
  const structure = child(vxc, 'Structure')
  if (!structure) {
    throw new Error('parseVxa: no <Structure> element')
  }
  const compression = structure.attrs.Compression || 'ASCII_READABLE'
  const X = num(structure, 'X_Voxels')
  const Y = num(structure, 'Y_Voxels')
  const Z = num(structure, 'Z_Voxels')
  for (const [nm, v] of [['X_Voxels', X], ['Y_Voxels', Y], ['Z_Voxels', Z]]) {
    if (!Number.isInteger(v) || v < 1) {
      throw new Error(`parseVxa: <${nm}> must be a positive integer`)
    }
  }
  const layers = childrenNamed(child(structure, 'Data') || {children: []}, 'Layer')
  if (layers.length !== Z) {
    throw new Error(`parseVxa: ${layers.length} Data layers, expected Z_Voxels = ${Z}`)
  }

  // palette
  const palette = child(vxc, 'Palette')
  const mats = palette ? childrenNamed(palette, 'Material') : []
  const remap = new Map() // source id -> new id
  const materials = mats.map((m, n) => {
    const src = Number(m.attrs.ID)
    if (!Number.isInteger(src) || src < 1) {
      throw new Error(`parseVxa: material ${n} has an invalid ID '${m.attrs.ID}'`)
    }
    if (remap.has(src)) {
      throw new Error(`parseVxa: duplicate material ID ${src}`)
    }
    remap.set(src, n + 1)
    const display = child(m, 'Display')
    const comp = (name) => num(display, name, name === 'Alpha' ? 1 : 0)
    const nameEl = child(m, 'Name')
    const cilia = descendant(m, 'Cilia')
    const cte = descendant(m, 'CTE')
    return {
      id: n + 1,
      name: nameEl ? nameEl.text.trim() : `Material ${src}`,
      color: [comp('Red'), comp('Green'), comp('Blue'), comp('Alpha')],
      sourceCode: src,
      bio: {cte: cte ? Number(cte.text) : null, cilia: cilia ? Number(cilia.text) : null},
    }
  })
  if (materials.length > 255) {
    throw new Error('parseVxa: more than 255 materials')
  }
  const lut = new Uint8Array(256) // source id -> new id, 0 = unknown
  for (const [s, n] of remap) {
    if (s < 256) {
      lut[s] = n
    }
  }

  // voxel data -> grid order
  const total = X * Y * Z
  const cells = new Uint8Array(total)
  const idx = indexer(X, Y, Z, layerOrder)
  const unknown = new Set()
  layers.forEach((layer, z) => {
    const bytes = layerBytes(layer.text, compression, X * Y, z)
    for (let s = 0; s < bytes.length; s++) {
      const v = bytes[s]
      if (v === 0) {
        continue
      }
      const id = lut[v]
      if (id === 0) {
        unknown.add(v)
        continue
      }
      cells[idx(s, z)] = id
    }
  })
  if (unknown.size) {
    throw new Error(`parseVxa: voxels use material ids not in the palette: ${[...unknown].join(', ')}`)
  }

  const grid = {
    dims: [X, Y, Z],
    axes: ['x', 'y', 'z'],
    cells,
    materials,
    placement: {
      frame: 'world',
      matrix: Float64Array.of(d, 0, 0, 0, 0, d, 0, 0, 0, 0, d, 0, d / 2, d / 2, d / 2, 1),
    },
    meta: {
      source: 'vxa',
      compression,
      layerOrder,
      lattice: {
        dim: d,
        adj: [num(lattice, 'X_Dim_Adj', 1), num(lattice, 'Y_Dim_Adj', 1), num(lattice, 'Z_Dim_Adj', 1)],
        lineOffset: [num(lattice, 'X_Line_Offset', 0), num(lattice, 'Y_Line_Offset', 0)],
        layerOffset: [num(lattice, 'X_Layer_Offset', 0), num(lattice, 'Y_Layer_Offset', 0)],
      },
    },
  }

  // phase offset
  const po = child(structure, 'PhaseOffset')
  if (po) {
    const pl = childrenNamed(po, 'Layer')
    if (pl.length !== Z) {
      throw new Error(`parseVxa: ${pl.length} PhaseOffset layers, expected ${Z}`)
    }
    const values = new Float32Array(total)
    pl.forEach((layer, z) => {
      const parts = layer.text.split(',')
      // tolerate a trailing comma
      if (parts.length === X * Y + 1 && parts[parts.length - 1].trim() === '') {
        parts.pop()
      }
      if (parts.length !== X * Y) {
        throw new Error(`parseVxa: PhaseOffset layer ${z} has ${parts.length} values, expected ${X * Y}`)
      }
      for (let s = 0; s < parts.length; s++) {
        const v = Number(parts[s])
        if (!Number.isFinite(v)) {
          throw new Error(`parseVxa: PhaseOffset layer ${z} value ${s} is not a number: '${parts[s].trim()}'`)
        }
        values[idx(s, z)] = v
      }
    })
    let lo = Infinity
    let hi = -Infinity
    let anyOcc = false
    for (let c = 0; c < total; c++) {
      if (cells[c] !== 0) {
        anyOcc = true
        lo = Math.min(lo, values[c])
        hi = Math.max(hi, values[c])
      }
    }
    if (!anyOcc) {
      for (let c = 0; c < total; c++) {
        lo = Math.min(lo, values[c])
        hi = Math.max(hi, values[c])
      }
    }
    grid.scalars = [{name: 'phaseOffset', at: 'cell', values, range: [lo, hi]}]
  }

  if (options.validate !== false) {
    const errs = validateGrid(grid)
    if (errs.length) {
      throw new Error('parseVxa: grid failed validation:\n  ' + errs.join('\n  '))
    }
  }
  return grid
}

// (s = position within the layer, z) -> voxgrid cell index.
function indexer(X, Y, Z, order) {
  if (order === 'x-fastest') {
    // s = x + y * X
    return (s, z) => {
      const x = s % X
      const y = (s - x) / X
      return (x * Y + y) * Z + z
    }
  }
  // s = y + x * Y
  return (s, z) => {
    const y = s % Y
    const x = (s - y) / Y
    return (x * Y + y) * Z + z
  }
}

function layerBytes(text, compression, expected, z) {
  let bytes
  if (compression === 'ASCII_READABLE') {
    const t = text.trim()
    bytes = new Uint8Array(t.length)
    for (let i = 0; i < t.length; i++) {
      const v = t.charCodeAt(i) - 48
      if (v < 0 || v > 9) {
        throw new Error(`parseVxa: layer ${z}: '${t[i]}' is not a digit`)
      }
      bytes[i] = v
    }
  } else if (compression === 'BASE64') {
    bytes = base64ToBytes(text.trim())
  } else if (compression === 'ZLIB') {
    throw new Error('parseVxa: Compression="ZLIB" is not supported in v0 (no inflate dependency); re-save the file as ASCII_READABLE or BASE64')
  } else {
    throw new Error(`parseVxa: unknown Compression '${compression}'`)
  }
  if (bytes.length !== expected) {
    throw new Error(`parseVxa: layer ${z} has ${bytes.length} voxels, expected X*Y = ${expected}`)
  }
  return bytes
}

function base64ToBytes(s) {
  const bin = atob(s) // global in Node >= 16 and all browsers/workers
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i)
  }
  return out
}
