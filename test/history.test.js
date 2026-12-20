import test from 'node:test'
import {readFileSync} from 'node:fs'
import {parseHistory, parseHistoryStream, HistoryParser} from '../src/index.js'
import {validateGrid, identity} from '@bldrs-ai/voxgrid'

const text = readFileSync(new URL('./fixtures/tiny.history', import.meta.url), 'utf8')
const close = (t, a, b, eps = 1e-6) => t.assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`)

test('settings: rescale, voxel size, material colours', (t) => {
  const {settings} = parseHistory(text)
  t.assert.equal(settings.rescale, 0.001)
  t.assert.equal(settings.voxelSize, 0.02)
  t.assert.deepEqual(settings.matColors, {1: [0, 0.9, 0.9, 0.9], 2: [0.9, 0, 0, 0.95]})
})

test('frames: noise skipped, times (not steps), per-frame counts', (t) => {
  const {instanceTrack: {frames}} = parseHistory(text)
  t.assert.equal(frames.length, 3)
  t.assert.deepEqual(frames.map((f) => f.time), [0.0005, 0.0105, 0.02])
  t.assert.deepEqual(frames.map((f) => f.materials.length), [2, 1, 0])
})

test('records: rescale to metres, scale from corners, quaternions', (t) => {
  const f = parseHistory(text).instanceTrack.frames[0]
  t.assert.ok(f.materials instanceof Uint8Array)
  t.assert.deepEqual([...f.materials], [1, 2])
  // 10.0 file units * 0.001 = 0.01 m
  close(t, f.position[0], 0.01)
  close(t, f.position[3], 0.03)
  // scale = (10 - -10) * 0.001 / 0.02 = 1
  t.assert.deepEqual([...f.scale], [1, 1, 1, 1, 1, 1])
  // first voxel: angle 0, zero axis -> identity; second: 90 degrees about +z (axis normalised from (0,0,2))
  t.assert.deepEqual([...f.rotation.slice(0, 4)], [0, 0, 0, 1])
  close(t, f.rotation[4], 0)
  close(t, f.rotation[5], 0)
  close(t, f.rotation[6], Math.SQRT1_2)
  close(t, f.rotation[7], Math.SQRT1_2)
})

test('anisotropic scale and the link section are handled', (t) => {
  const f = parseHistory(text).instanceTrack.frames[1]
  // (12 - -10, 10 - -10, 5 - -10) * 0.001 / 0.02
  close(t, f.scale[0], 1.1)
  close(t, f.scale[1], 1)
  close(t, f.scale[2], 0.75)
  t.assert.equal(f.materials.length, 1, 'the |0,1,; link section is ignored')
})

test('the result is a valid instanceTrack on a grid', (t) => {
  const {instanceTrack} = parseHistory(text)
  const g = {
    dims: [1, 1, 1], axes: ['x', 'y', 'z'], cells: new Uint8Array(1),
    materials: [{id: 1, name: 'a', color: [0, 1, 1]}, {id: 2, name: 'b', color: [1, 0, 0]}],
    placement: {frame: 'world', matrix: identity()}, instanceTrack,
  }
  t.assert.deepEqual(validateGrid(g), [])
})

test('CRLF input', (t) => {
  const r = parseHistory(text.replace(/\n/g, '\r\n'))
  t.assert.equal(r.instanceTrack.frames.length, 3)
  t.assert.equal(r.settings.voxelSize, 0.02)
})

test('line-by-line parser with onFrame and without keeping frames', (t) => {
  const seen = []
  const p = new HistoryParser({onFrame: (f) => seen.push(f.time), keepFrames: false})
  for (const line of text.split('\n')) {
    p.pushLine(line)
  }
  const r = p.finish()
  t.assert.deepEqual(seen, [0.0005, 0.0105, 0.02])
  t.assert.equal(r.instanceTrack.frames.length, 0)
  t.assert.equal(p.frameCount, 3)
})

test('stream parser copes with chunks that split lines anywhere', async (t) => {
  const chunks = []
  for (let i = 0; i < text.length; i += 7) {
    chunks.push(text.slice(i, i + 7))
  }
  const r = await parseHistoryStream(chunks)
  const whole = parseHistory(text)
  t.assert.deepEqual(r.settings, whole.settings)
  t.assert.deepEqual(r.instanceTrack, whole.instanceTrack)
})

test('errors: bad record, frame before voxel_size, malformed header', (t) => {
  t.assert.throws(() => parseHistory('{{{setting}}}<voxel_size>1</voxel_size>\n<<<Step0 Time:0>>>1,2,3;<<<>>>'), /record 0 has 3 fields/)
  t.assert.throws(() => parseHistory('<<<Step0 Time:0>>>1,2,3<<<>>>'), /voxel_size/)
  t.assert.throws(() => parseHistory('<<<Step0 Tyme:0>>>'), /malformed/)
  t.assert.throws(() => parseHistory('{{{setting}}}<rescale>abc</rescale>'), /not a number/)
})

test('material ids over 255 give a Uint16Array', (t) => {
  const rec = '0,0,0,0,0,0,0,-1,-1,-1,1,1,1,300,0,'
  const r = parseHistory(`{{{setting}}}<voxel_size>1</voxel_size>\n<<<Step0 Time:0>>>${rec};<<<>>>`)
  t.assert.ok(r.instanceTrack.frames[0].materials instanceof Uint16Array)
})
