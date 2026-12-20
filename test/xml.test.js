import test from 'node:test'
import {parseXml} from '../src/index.js'

test('elements, attributes, text, entities, CDATA, comments, prolog', (t) => {
  const root = parseXml(`<?xml version="1.0"?>
<!DOCTYPE a>
<a x="1" y='two &amp; three'>
  <!-- skip <b> -->
  <b>hi &lt;there&gt; &#65;&#x42;</b>
  <c/>
  <d k = "v" />
  <e><![CDATA[<raw> & ]]></e>
</a>`)
  t.assert.equal(root.name, 'a')
  t.assert.deepEqual(root.attrs, {x: '1', y: 'two & three'})
  t.assert.deepEqual(root.children.map((c) => c.name), ['b', 'c', 'd', 'e'])
  t.assert.equal(root.children[0].text, 'hi <there> AB')
  t.assert.deepEqual(root.children[2].attrs, {k: 'v'})
  t.assert.equal(root.children[3].text, '<raw> & ')
})

test('attribute values may contain >', (t) => {
  const r = parseXml('<a q="1>2"><b/></a>')
  t.assert.equal(r.attrs.q, '1>2')
  t.assert.equal(r.children.length, 1)
})

test('malformed input throws', (t) => {
  t.assert.throws(() => parseXml('<a><b></a>'), /unexpected end tag/)
  t.assert.throws(() => parseXml('<a>'), /unclosed/)
  t.assert.throws(() => parseXml('<a/><b/>'), /exactly one root/)
  t.assert.throws(() => parseXml('<a><![CDATA[x</a>'), /CDATA/)
  t.assert.throws(() => parseXml('<a><!-- x</a>'), /comment/)
  t.assert.throws(() => parseXml(''), /exactly one root/)
})
