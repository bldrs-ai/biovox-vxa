import test from 'node:test'
import {readFileSync} from 'node:fs'
import {parseVxa} from '../src/index.js'
import {validateGrid, cellIndex, indexToParent} from '@bldrs-ai/voxgrid'

const tiny = readFileSync(new URL('./fixtures/tiny.vxa', import.meta.url), 'latin1')

test('tiny fixture: dims, axes, placement with cell-centre convention', (t) => {
  const g = parseVxa(tiny)
  t.assert.deepEqual(g.dims, [3, 2, 2])
  t.assert.deepEqual(g.axes, ['x', 'y', 'z'])
  t.assert.ok(g.cells instanceof Uint8Array)
  t.assert.deepEqual(validateGrid(g), [])
  // pitch 0.5 isotropic; index (0,0,0) is the centre (0.25, 0.25, 0.25)
  t.assert.deepEqual(indexToParent(g.placement.matrix, [0, 0, 0]), [0.25, 0.25, 0.25])
  t.assert.deepEqual(indexToParent(g.placement.matrix, [2, 1, 1]), [1.25, 0.75, 0.75])
  t.assert.equal(g.placement.frame, 'world')
})

test('x-fastest layer order is transposed into c = (i*n1 + j)*n2 + k', (t) => {
  const g = parseVxa(tiny)
  const at = (x, y, z) => g.cells[cellIndex(g.dims, x, y, z)]
  // layer 0 "130000": s=0 -> (0,0), s=1 -> (1,0): original ids 1 and 3 -> 1 and 2
  t.assert.equal(at(0, 0, 0), 1)
  t.assert.equal(at(1, 0, 0), 2)
  // layer 1 "000007": s=5 -> x=2, y=1: original id 7 -> 3
  t.assert.equal(at(2, 1, 1), 3)
  t.assert.equal(g.cells.filter((v) => v !== 0).length, 3)
  // y-fastest reads s=1 as (x=0,y=1); s=5 is (x=2,y=1) either way
  const h = parseVxa(tiny, {layerOrder: 'y-fastest'})
  t.assert.equal(h.cells[cellIndex(h.dims, 0, 1, 0)], 2)
  t.assert.equal(h.cells[cellIndex(h.dims, 2, 1, 1)], 3)
  t.assert.throws(() => parseVxa(tiny, {layerOrder: 'z'}), /layerOrder/)
})

test('materials: remapped to 1..n, sourceCode kept, colour, bio extras', (t) => {
  const g = parseVxa(tiny)
  t.assert.deepEqual(g.materials.map((m) => [m.id, m.sourceCode, m.name]), [[1, 1, 'Soft & Passive'], [2, 3, 'Active+'], [3, 7, 'Hard']])
  t.assert.deepEqual(g.materials[1].color, [1, 0, 0, 0.5])
  t.assert.deepEqual(g.materials[2].color, [0, 0, 1, 1])
  t.assert.deepEqual(g.materials[0].bio, {cte: 0, cilia: null})
  t.assert.deepEqual(g.materials[1].bio, {cte: 0.01, cilia: 2.5})
  t.assert.deepEqual(g.materials[2].bio, {cte: -0.01, cilia: null})
})

test('phaseOffset scalar follows the same transposition and has a range over occupied cells', (t) => {
  const g = parseVxa(tiny)
  const s = g.scalars[0]
  t.assert.equal(s.name, 'phaseOffset')
  t.assert.equal(s.at, 'cell')
  t.assert.ok(s.values instanceof Float32Array)
  t.assert.equal(s.values.length, 12)
  const at = (x, y, z) => s.values[cellIndex(g.dims, x, y, z)]
  t.assert.ok(Math.abs(at(1, 0, 0) - 0.1) < 1e-6)
  t.assert.ok(Math.abs(at(0, 1, 0) - 0.3) < 1e-6)
  t.assert.ok(Math.abs(at(2, 1, 1) - -0.5) < 1e-6)
  // occupied cells hold 0.0, 0.1, -0.5
  t.assert.deepEqual(s.range.map((v) => Math.round(v * 1e6) / 1e6), [-0.5, 0.1])
})

test('BASE64 layers read the same grid', (t) => {
  const b64 = (arr) => Buffer.from(arr).toString('base64')
  const xml = tiny
    .replace('Compression="ASCII_READABLE"', 'Compression="BASE64"')
    .replace('<![CDATA[130000]]>', `<![CDATA[${b64([1, 3, 0, 0, 0, 0])}]]>`)
    .replace('<![CDATA[000007]]>', `<![CDATA[${b64([0, 0, 0, 0, 0, 7])}]]>`)
  const a = parseVxa(tiny)
  const b = parseVxa(xml)
  t.assert.deepEqual(b.cells, a.cells)
  t.assert.equal(b.meta.compression, 'BASE64')
})

test('ZLIB is rejected with a clear error; unknown compression too', (t) => {
  t.assert.throws(() => parseVxa(tiny.replace('ASCII_READABLE', 'ZLIB')), /ZLIB.*not supported/)
  t.assert.throws(() => parseVxa(tiny.replace('ASCII_READABLE', 'LZMA')), /unknown Compression/)
})

test('errors: structure mismatches', (t) => {
  t.assert.throws(() => parseVxa(tiny.replace('130000', '13000')), /layer 0 has 5 voxels/)
  t.assert.throws(() => parseVxa(tiny.replace('<Z_Voxels>2', '<Z_Voxels>3')), /2 Data layers, expected/)
  t.assert.throws(() => parseVxa(tiny.replace('000007', '000009')), /not in the palette: 9/)
  t.assert.throws(() => parseVxa(tiny.replace('130000', '13x000')), /not a digit/)
  t.assert.throws(() => parseVxa(tiny.replace('<Lattice_Dim>0.5', '<Lattice_Dim>0')), /Lattice_Dim/)
  t.assert.throws(() => parseVxa(tiny.replace('0.0, 0.1, 0.2, 0.3, 0.4, 0.5', '0.0, 0.1')), /PhaseOffset layer 0 has 2 values/)
  t.assert.throws(() => parseVxa('<VXC/>'), /expected <VXA>/)
  t.assert.throws(() => parseVxa('<VXA/>'), /no <VXC>/)
})

test('a file without PhaseOffset has no scalars', (t) => {
  const xml = tiny.replace(/<PhaseOffset>[\s\S]*<\/PhaseOffset>/, '')
  t.assert.equal(parseVxa(xml).scalars, undefined)
})

test('a palette-less file with empty cells is still a valid grid', (t) => {
  const xml = tiny.replace(/<Palette>[\s\S]*<\/Palette>/, '<Palette/>').replace('130000', '000000').replace('000007', '000000')
  const g = parseVxa(xml)
  t.assert.deepEqual(g.materials, [])
  t.assert.deepEqual(validateGrid(g), [])
})
