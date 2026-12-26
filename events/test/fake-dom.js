// DOM mínimo para rodar o APP_JS do dashboard nos testes (sem jsdom): só o que o app usa.
class Node {
  constructor(tag, doc) { this.tagName = String(tag).toUpperCase(); this.doc = doc; this.attrs = {}; this.children = []; this.parentNode = null; this._text = ''; this.hidden = false; this.style = {}; this.classList = { add: (c) => this.setAttribute('class', ((this.attrs.class || '') + ' ' + c).trim()) }; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.doc.ids[v] = this; }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  set className(v) { this.attrs.class = v; }
  get className() { return this.attrs.class || ''; }
  set title(v) { this.attrs.title = v; }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  replaceChildren(...cs) { this.children = []; this._text = ''; cs.forEach((c) => { if (c === '' || c === null || c === undefined) return; this.appendChild(typeof c === 'string' ? new Text(c) : c); }); }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((x) => x !== this); }
  set textContent(v) { this.children = []; this._text = String(v); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  addEventListener() {}
  focus() {}
  scrollIntoView() {}
  closest() { return null; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  get firstChild() { return this.children[0] || null; }
  get clientWidth() { return 600; }
}
class Text { constructor(t) { this.textContent = t; } }

export function fakeDom() {
  const doc = { ids: {}, visibilityState: 'visible' };
  doc.createElement = (t) => new Node(t, doc);
  doc.createElementNS = (_, t) => new Node(t, doc);
  doc.createTextNode = (t) => new Text(t);
  doc.getElementById = (id) => doc.ids[id] || (doc.ids[id] = Object.assign(new Node('div', doc), { attrs: { id } }));
  doc.querySelectorAll = () => [];
  doc.addEventListener = () => {};
  doc.body = new Node('body', doc);
  const win = { matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {} };
  return { document: doc, window: win };
}

/** Roda o APP_JS com fetch apontando para o Worker de teste e espera a primeira carga. */
export async function runApp(appJs, fetchImpl) {
  const { document, window } = fakeDom();
  const timers = [];
  const fn = new Function('window', 'document', 'fetch', 'location', 'history', 'requestAnimationFrame', 'setInterval', 'setTimeout', 'clearTimeout', appJs);
  fn(window, document, fetchImpl, { hash: '', href: '' }, { replaceState() {} }, () => {}, (f) => timers.push(f), () => 0, () => {});
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
  return document;
}
