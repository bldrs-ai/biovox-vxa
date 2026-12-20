/**
 * A minimal, dependency-free XML reader, enough for VXA files. It works
 * wherever JavaScript does (Node, browser, worker); DOMParser exists only in
 * browsers' main threads.
 *
 * Supports: prolog and processing instructions (skipped), comments (skipped),
 * DOCTYPE without an internal subset (skipped), CDATA, attributes in single or
 * double quotes, self-closing tags, the five named entities and numeric
 * references. Not supported: namespaces (prefixes stay in the name), DTD
 * internal subsets, entity declarations.
 *
 * @typedef {{name: string, attrs: Record<string, string>, children: XmlNode[], text: string}} XmlNode
 */

const ENT = {lt: '<', gt: '>', amp: '&', quot: '"', apos: "'"}

function decode(s) {
  if (s.indexOf('&') < 0) {
    return s
  }
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (whole, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return String.fromCodePoint(cp)
    }
    return Object.prototype.hasOwnProperty.call(ENT, e) ? ENT[e] : whole
  })
}

/**
 * @param {string} xml
 * @return {XmlNode} the root element
 */
export function parseXml(xml) {
  const root = {name: '#document', attrs: {}, children: [], text: ''}
  const stack = [root]
  let i = 0
  const n = xml.length
  const fail = (msg) => {
    throw new Error(`XML: ${msg} at offset ${i}`)
  }
  while (i < n) {
    const lt = xml.indexOf('<', i)
    const top = stack[stack.length - 1]
    if (lt < 0) {
      top.text += decode(xml.slice(i))
      break
    }
    if (lt > i) {
      top.text += decode(xml.slice(i, lt))
    }
    i = lt
    if (xml.startsWith('<!--', i)) {
      const e = xml.indexOf('-->', i + 4)
      if (e < 0) {
        fail('unterminated comment')
      }
      i = e + 3
    } else if (xml.startsWith('<![CDATA[', i)) {
      const e = xml.indexOf(']]>', i + 9)
      if (e < 0) {
        fail('unterminated CDATA')
      }
      top.text += xml.slice(i + 9, e)
      i = e + 3
    } else if (xml.startsWith('<?', i)) {
      const e = xml.indexOf('?>', i + 2)
      if (e < 0) {
        fail('unterminated processing instruction')
      }
      i = e + 2
    } else if (xml.startsWith('<!', i)) {
      const e = xml.indexOf('>', i + 2)
      if (e < 0) {
        fail('unterminated declaration')
      }
      i = e + 1
    } else if (xml.startsWith('</', i)) {
      const e = xml.indexOf('>', i + 2)
      if (e < 0) {
        fail('unterminated end tag')
      }
      const name = xml.slice(i + 2, e).trim()
      if (stack.length < 2 || top.name !== name) {
        fail(`unexpected end tag </${name}>` + (stack.length > 1 ? `, open is <${top.name}>` : ''))
      }
      stack.pop()
      i = e + 1
    } else {
      // start tag: find the closing '>' outside quotes
      let j = i + 1
      let q = null
      while (j < n) {
        const ch = xml[j]
        if (q) {
          if (ch === q) {
            q = null
          }
        } else if (ch === '"' || ch === "'") {
          q = ch
        } else if (ch === '>') {
          break
        }
        j++
      }
      if (j >= n) {
        fail('unterminated start tag')
      }
      let body = xml.slice(i + 1, j)
      const selfClose = body.endsWith('/')
      if (selfClose) {
        body = body.slice(0, -1)
      }
      const m = /^([^\s/>]+)/.exec(body)
      if (!m) {
        fail('empty tag name')
      }
      const attrs = {}
      const re = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
      re.lastIndex = m[0].length
      let a
      while ((a = re.exec(body)) !== null) {
        attrs[a[1]] = decode(a[2] !== undefined ? a[2] : a[3])
      }
      const node = {name: m[1], attrs, children: [], text: ''}
      top.children.push(node)
      if (!selfClose) {
        stack.push(node)
      }
      i = j + 1
    }
  }
  if (stack.length !== 1) {
    fail(`unclosed element <${stack[stack.length - 1].name}>`)
  }
  if (root.children.length !== 1) {
    fail('expected exactly one root element')
  }
  return root.children[0]
}

/** First direct child with this name, or undefined. */
export function child(node, name) {
  return node.children.find((c) => c.name === name)
}

/** All direct children with this name. */
export function childrenNamed(node, name) {
  return node.children.filter((c) => c.name === name)
}

/** First descendant (depth-first) with this name, or undefined. */
export function descendant(node, name) {
  for (const c of node.children) {
    if (c.name === name) {
      return c
    }
    const d = descendant(c, name)
    if (d) {
      return d
    }
  }
  return undefined
}
