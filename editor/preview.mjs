// Pictures instead of code: PNG and JPEG files, and the SVG images inside an XML file.
//
// Everything is drawn by <img>. There an SVG cannot run scripts or load anything, so a file from
// somebody else's repository is safe to look at.

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'

/** Addresses of the SVG images in a text: the text may be one, or have any number of them inside. */
export function svgsIn(xml) {
  const root = parseXml(xml)
  return root ? svgElements(root).map(addressOfSvg) : []
}

function parseXml(xml) {
  const page = new DOMParser().parseFromString(xml.trim(), 'text/xml')
  const isBroken = page.querySelector('parsererror') !== null
  return isBroken ? null : page.documentElement
}

function svgElements(element) {
  // Some files leave out the namespace.
  const isSvg = element.localName === 'svg' && [SVG_NAMESPACE, null].includes(element.namespaceURI)
  if (isSvg) return [element]
  if (element.children.length > 0) return [...element.children].flatMap(svgElements)

  // An image can also be kept as text: <icon><![CDATA[<svg>…</svg>]]></icon>
  const text = element.textContent.trim()
  const inner = /^<(svg|\?xml)\b/.test(text) ? parseXml(text) : null
  return inner ? svgElements(inner) : []
}

function addressOfSvg(element) {
  let svg = new XMLSerializer().serializeToString(element)
  if (element.namespaceURI === null) svg = svg.replace('<svg', `<svg xmlns="${SVG_NAMESPACE}"`)
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

/** Draws the pictures of the old and the new version. Without changes there are only new ones. */
export function drawPictures(container, { before, after }, hasChanges) {
  const isPair = before.length > 0 && after.length > 0
  const sides = []
  if (before.length > 0) sides.push(drawSide(isPair ? 'Before' : 'Deleted', before))
  if (after.length > 0) sides.push(drawSide(isPair ? 'After' : hasChanges ? 'Added' : '', after))
  container.replaceChildren(...sides)
}

function drawSide(title, addresses) {
  const side = document.createElement('section')
  const heading = document.createElement('h2')
  heading.textContent = title
  side.append(heading, ...addresses.map(drawPicture))
  return side
}

function drawPicture(address) {
  const isSvg = address.startsWith('data:image/svg+xml')
  const figure = document.createElement('figure')
  const caption = document.createElement('figcaption')
  const image = document.createElement('img')
  image.className = isSvg ? 'svg' : ''
  image.onload = () => {
    if (!isSvg) caption.textContent = `${image.naturalWidth} × ${image.naturalHeight}` // an SVG has any size
  }
  image.onerror = () => {
    image.remove()
    caption.textContent = 'Cannot show this image.'
  }
  image.src = address
  figure.append(image, caption)
  return figure
}
