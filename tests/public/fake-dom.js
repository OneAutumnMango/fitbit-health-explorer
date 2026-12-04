// Just enough of a DOM to run the tab and shell scripts in a test.
const path = require('path');

class El {
  constructor(tag, doc) {
    Object.assign(this, {
      tagName: tag.toUpperCase(), doc, parent: null, nodes: [], attrs: {}, dataset: {}, style: {},
      listeners: {}, className: '', value: '', hidden: false, disabled: false, offsetHeight: 0,
    });
    this.classList = { toggle() {} };
  }
  get id() { return this.attrs.id || ''; }
  get children() { return this.nodes.filter((n) => n instanceof El); }
  get childElementCount() { return this.children.length; }
  get textContent() { return this.nodes.map((n) => (n instanceof El ? n.textContent : n)).join(''); }
  set textContent(text) { this.replaceChildren(String(text)); }
  get isConnected() { return this === this.doc.body || !!this.parent?.isConnected; }
  setAttribute(name, value) { this.attrs[name] = String(value); if (name === 'value') this.value = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  removeAttribute(name) { delete this.attrs[name]; }
  append(...nodes) {
    for (const node of nodes) {
      if (node instanceof El) { node.remove(); node.parent = this; }
      this.nodes.push(node);
    }
  }
  after(node) { node.remove(); node.parent = this.parent; this.parent.nodes.splice(this.parent.nodes.indexOf(this) + 1, 0, node); }
  remove() {
    if (!this.parent) return;
    if (this.contains(this.doc.activeElement)) this.doc.activeElement = this.doc.body;
    this.parent.nodes.splice(this.parent.nodes.indexOf(this), 1);
    this.parent = null;
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.remove();
    this.nodes = [];
    this.append(...nodes);
  }
  contains(el) { return el === this || this.children.some((c) => c.contains(el)); }
  matches(selector) {
    return selector.split(',').some((part) => {
      if (part.startsWith('#')) return this.id === part.slice(1);
      if (part.endsWith(':enabled')) {
        return this.matches(part.slice(0, -':enabled'.length).split(' ').at(-1)) && !('disabled' in this.attrs) && !this.disabled;
      }
      const [, tag, cls, attr] = /^\s*([a-z0-9]*)(?:\.([\w-]+))?(?:\[([\w-]+)\])?\s*$/i.exec(part);
      return (!tag || this.tagName === tag.toUpperCase()) && (!cls || this.className.split(' ').includes(cls))
        && (!attr || attr in this.attrs);
    });
  }
  querySelectorAll(selector) {
    return this.children.flatMap((c) => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  addEventListener(type, fn) {
    this.listeners[type] ||= [];
    this.listeners[type].push(fn);
  }
  fire(type, event = {}) {
    return Promise.all((this.listeners[type] || []).map((fn) => fn({ preventDefault() {}, target: this, ...event })));
  }
  click() { return this.fire('click'); }
  focus() { this.doc.activeElement = this; }
  scrollIntoView() {}
  scrollTo() {}
  reset() {}
}

// Set the browser globals, with UI from charts.js; `ids` are elements of the page.
function install(t, ids = []) {
  const doc = {
    listeners: {},
    createElement: (tag) => new El(tag, doc),
    createElementNS: (_ns, tag) => new El(tag, doc),
    addEventListener() {},
  };
  doc.body = new El('body', doc);
  doc.documentElement = new El('html', doc);
  doc.activeElement = doc.body;
  doc.getElementById = (id) => doc.body.querySelectorAll('[id]').find((el) => el.id === id) || null;
  for (const id of ids) {
    const el = new El('div', doc);
    el.setAttribute('id', id);
    doc.body.append(el);
  }
  const globals = {
    document: doc,
    window: { addEventListener() {}, scrollTo() {} },
    location: { hash: '' },
    localStorage: { getItem: () => 'dark', setItem() {} },
    requestAnimationFrame: () => {},
    ResizeObserver: class { observe() {} },
  };
  const before = Object.fromEntries([...Object.keys(globals), 'UI'].map((key) => [key, globalThis[key]]));
  Object.assign(globalThis, globals, { UI: require('../../public/charts') });
  t.after(() => Object.assign(globalThis, before));
  return doc;
}

// Run a page script afresh.
function load(file) {
  const full = path.join(__dirname, '../../public', file);
  delete require.cache[require.resolve(full)];
  require(full);
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

module.exports = { install, load, settle };
