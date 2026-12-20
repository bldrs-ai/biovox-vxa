# biovox-vxa

Reads Voxelyze/VoxCad `.vxa` files and voxcraft-sim `.history` files into
[`@bldrs-ai/voxgrid`](https://github.com/bldrs-ai/voxgrid) data. Local only for
now; no repository yet. Depends on voxgrid via `file:../voxgrid`.

```js
import {parseVxa, parseHistory, parseHistoryStream, HistoryParser} from 'biovox-vxa'

const grid = parseVxa(xmlString)                  // a voxgrid grid, validated
const {settings, instanceTrack} = parseHistory(text)
grid.instanceTrack = instanceTrack                // frames of per-instance lists, in metres
```

## parseVxa(xml, {layerOrder?, validate?})

- `Lattice_Dim` is an isotropic pitch in the placement matrix, cell-centre
  convention (translation of half a cell). Frame is `'world'`, metres.
  `*_Dim_Adj` and the line/layer offsets are read into `grid.meta.lattice`
  but not applied.
- dims `[X_Voxels, Y_Voxels, Z_Voxels]`, axes `['x','y','z']`, converted to
  voxgrid's `c = (x*Y + y)*Z + z`.
- Layer order inside a z layer is x fastest
  (`idx = x + y*X`), verified against VoxCad's `CVXC_Structure::GetIndex` (`x + X*y + X*Y*z`, layers in z order); `layerOrder: 'y-fastest'` is kept only as an escape hatch.
- Palette ids are remapped to 1..n (file order), original in `sourceCode`;
  `material.bio = {cte, cilia}` (`null` when the file has none).
- `PhaseOffset` becomes the dense cell scalar `phaseOffset`; its range covers
  occupied cells.
- ASCII_READABLE and BASE64 are read. ZLIB throws a clear error (v0 has no
  inflate dependency).
- XML is read by a small built-in parser (`src/xml.js`), so it runs in Node,
  browsers and workers alike (DOMParser is main-thread browser only). It
  handles what VXA uses, not namespaces or DTD subsets.

## parseHistory(text), HistoryParser, parseHistoryStream(chunks)

Reads the `{{{setting}}}` lines and `<<<StepN Time:t>>>` frames, skipping
anything else. File values times `rescale` are metres; scale per axis is
`(ppp - nnn) * rescale / voxel_size`; rotation is a unit quaternion `[x, y, z, w]`, converted once at parse time
from voxcraft's angle in degrees and axis (a zero axis or zero angle is the
identity `[0, 0, 0, 1]`). Material colours are sRGB display values, as
in voxgrid (see its README for the three.js conversion).
Frames are timed by `Time`. A `|` link section after the records is ignored.
`HistoryParser.pushLine(line)` is the streaming core (`onFrame`,
`keepFrames: false` keep memory flat).

Lab sample files are not in this repository (their licence is unclear); tests
use hand-made fixtures in `test/fixtures/`.

## Tests

```
npm install && npm test
```
