/** Readable text of an artifact page, for an agent that does not need the markup. */

const BLOCKS =
  'p,div,section,article,header,footer,main,aside,nav,h1,h2,h3,h4,h5,h6,li,tr,br,hr,pre,blockquote,dt,dd,figcaption,caption,option,button,title'

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
}

export async function pageText(html: Uint8Array): Promise<string> {
  let text = ''
  let hidden = 0
  const newline = () => {
    text += '\n'
  }
  const rewriter = new HTMLRewriter()
    .on('script,style,template', {
      element(el) {
        try {
          el.onEndTag(() => {
            hidden--
          })
        } catch {
          return // Self-closed, as `<style/>` inside an SVG: nothing to hide.
        }
        hidden++
      }
    })
    .on(BLOCKS, { element: newline })
    .on('td,th', {
      element() {
        text += ' '
      }
    })
    .onDocument({
      text(chunk) {
        if (hidden === 0) text += chunk.text
      }
    })
  await rewriter.transform(new Response(html)).arrayBuffer()
  return decodeEntities(text)
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n\s*/g, '\n')
    .trim()
}

// HTMLRewriter hands text over undecoded.
function decodeEntities(s: string): string {
  return s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (whole, dec, hex, name) => {
    if (name) return NAMED[name.toLowerCase()] ?? whole
    const code = dec ? Number(dec) : Number.parseInt(hex, 16)
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole
  })
}
