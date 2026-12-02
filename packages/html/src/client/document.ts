/**
 * Iframe documents. Both run in an opaque-origin sandbox with scripts allowed
 * and carry the bridge as their first script.
 *
 * | Document | Page scripts | Network | Local assets |
 * |---|---|---|---|
 * | Static | removed | blocked by CSP | stylesheets as `<style>`, images as data URLs |
 * | Interactive | run | allowed | scripts, stylesheets and images packed |
 */
import DOMPurify from 'dompurify'
import { bridgeScript } from './bridge.ts'
import { encodeText } from './bytes.ts'
import { inlineAssets, type HtmlAsset } from './pack.ts'
import { NODE_ATTRIBUTE } from './source-map.ts'

function nonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Static document: sanitized markup, no page scripts, no network, the bridge allowed by nonce.
 * @param html - annotated document text.
 * @param assets - packed assets; stylesheets and images apply.
 * @returns complete document text.
 */
export function createStaticDocument(html: string, assets: readonly HtmlAsset[]): string {
  const clean = DOMPurify.sanitize(inlineAssets(html, assets, true), {
    WHOLE_DOCUMENT: true,
    FORBID_TAGS: ['noscript', 'base', 'link', 'meta', 'iframe', 'frame', 'object', 'embed', 'set', 'animate', 'animateMotion', 'animateTransform'],
    FORBID_ATTR: ['href', 'xlink:href'],
  })
  const parsed = new DOMParser().parseFromString(clean, 'text/html')
  const key = nonce()
  const policy = parsed.createElement('meta')
  policy.setAttribute('http-equiv', 'Content-Security-Policy')
  policy.setAttribute('content', `default-src 'none'; script-src 'nonce-${key}'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'`)
  const charset = parsed.createElement('meta')
  charset.setAttribute('charset', 'utf-8')
  const script = parsed.createElement('script')
  script.setAttribute('nonce', key)
  script.textContent = bridgeScript(NODE_ATTRIBUTE)
  parsed.head.prepend(charset, policy, script)
  return `<!doctype html>${parsed.documentElement.outerHTML}`
}

/**
 * Insert the bridge as the first element of the head.
 * @param html - serialized annotated document, which always has a head.
 * @returns the document with the bridge.
 */
function withBridge(html: string): string {
  const script = `<script>${bridgeScript(NODE_ATTRIBUTE)}</script>`
  const head = /<head(?:\s[^>]*)?>/iu.exec(html)
  return head === null ? script + html : html.slice(0, head.index + head[0].length) + script + html.slice(head.index + head[0].length)
}

/**
 * Interactive document: a fixed bootstrap that writes the page into the sandbox.
 * Packed scripts and stylesheets become blob URLs created inside the sandbox,
 * because the opaque origin cannot load blob URLs the parent creates.
 * @param html - annotated document text.
 * @param assets - packed assets.
 * @returns bootstrap document text.
 */
export function createInteractiveDocument(html: string, assets: readonly HtmlAsset[]): string {
  const page = withBridge(inlineAssets(html, assets, false))
  const payload = encodeText(JSON.stringify({
    html: page,
    assets: assets.filter(asset => asset.kind !== 'image').map(asset => ({ kind: asset.kind, reference: asset.reference, text: asset.text })),
  }))
  return `<!doctype html><meta charset="utf-8"><script>(()=>{
const bytes=data=>Uint8Array.from(atob(data),character=>character.charCodeAt(0));
const text=data=>new TextDecoder('utf-8',{fatal:true}).decode(bytes(data));
const bundle=JSON.parse(text("${payload}"));
let html=bundle.html;
if(bundle.assets.length){
  const parsed=new DOMParser().parseFromString(html,'text/html');
  for(const asset of bundle.assets){
    const script=asset.kind==='script';
    const url=URL.createObjectURL(new Blob([asset.text],{type:script?'application/javascript':'text/css'}));
    const attribute=script?'src':'href';
    for(const element of parsed.querySelectorAll(script?'script[src]':'link[rel~="stylesheet" i][href]')){
      if(element.getAttribute(attribute)===asset.reference)element.setAttribute(attribute,url);
    }
  }
  html=(parsed.doctype?'<!DOCTYPE '+parsed.doctype.name+'>':'')+parsed.documentElement.outerHTML;
}
document.open();document.write(html);document.close();
})()</script>`
}
