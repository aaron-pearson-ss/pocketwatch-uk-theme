/**
 * Pocketwatch browser-local wishlist.
 *
 * Stores product handles in localStorage under `pw:wishlist` ("Saved on this device").
 * Shared by <pw-wishlist-button> (cards and product pages), the header count and
 * <pw-wishlist-page>. Fails gracefully when storage is blocked. Account sync is a
 * separate integration (see the setup guide).
 */
const KEY = 'pw:wishlist';
const EVENT = 'pw:wishlist:change';

const store = {
  available: (() => {
    try {
      const probe = '__pw_probe__';
      window.localStorage.setItem(probe, '1');
      window.localStorage.removeItem(probe);
      return true;
    } catch {
      return false;
    }
  })(),
  memory: /** @type {string[]} */ ([]),

  /** @returns {string[]} */
  read() {
    if (!this.available) return [...this.memory];
    try {
      const parsed = JSON.parse(window.localStorage.getItem(KEY) || '[]');
      return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
    } catch {
      return [];
    }
  },

  /** @param {string[]} handles */
  write(handles) {
    const unique = [...new Set(handles)].slice(0, 100);
    if (this.available) {
      try {
        window.localStorage.setItem(KEY, JSON.stringify(unique));
      } catch {
        this.available = false;
        this.memory = unique;
      }
    } else {
      this.memory = unique;
    }
    document.dispatchEvent(new CustomEvent(EVENT, { detail: { handles: unique } }));
  },

  /** @param {string} handle */
  has(handle) {
    return this.read().includes(handle);
  },

  /** @param {string} handle */
  toggle(handle) {
    const list = this.read();
    const next = list.includes(handle) ? list.filter((item) => item !== handle) : [handle, ...list];
    this.write(next);
    return next.includes(handle);
  },
};

window.PocketwatchWishlist = store;

function announce(message) {
  let region = document.getElementById('pw-wishlist-live');
  if (!region) {
    region = document.createElement('div');
    region.id = 'pw-wishlist-live';
    region.className = 'pw-visually-hidden';
    region.setAttribute('role', 'status');
    region.setAttribute('aria-live', 'polite');
    document.body.append(region);
  }
  region.textContent = '';
  requestAnimationFrame(() => {
    if (region) region.textContent = message;
  });
}

function updateHeaderCount() {
  const count = store.read().length;
  document.querySelectorAll('[data-pw-wishlist-count]').forEach((el) => {
    el.textContent = count ? String(count) : '';
    el.setAttribute('data-count', String(count));
  });
  document.querySelectorAll('[data-pw-wishlist-link]').forEach((link) => {
    const base = link.getAttribute('data-base-label') || link.getAttribute('aria-label') || 'Wishlist';
    link.setAttribute('data-base-label', base);
    link.setAttribute('aria-label', count ? `${base} (${count})` : base);
  });
}

class PwWishlistButton extends HTMLElement {
  #controller = /** @type {AbortController | null} */ (null);

  connectedCallback() {
    this.#controller?.abort();
    this.#controller = new AbortController();
    const { signal } = this.#controller;
    this.button = this.querySelector('button');
    this.button?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const handle = this.dataset.handle || '';
      if (!handle) return;
      const saved = store.toggle(handle);
      const strings = document.documentElement.dataset;
      announce(saved ? strings.pwWishlistAdded || 'Saved to your wishlist on this device.' : strings.pwWishlistRemoved || 'Removed from your wishlist.');
    }, { signal });
    document.addEventListener(EVENT, () => this.render(), { signal });
    window.addEventListener('storage', (event) => event.key === KEY && this.render(), { signal });
    this.render();
  }

  disconnectedCallback() {
    this.#controller?.abort();
  }

  render() {
    if (!this.button) return;
    const saved = store.has(this.dataset.handle || '');
    this.button.setAttribute('aria-pressed', String(saved));
    const label = saved ? this.button.dataset.labelRemove : this.button.dataset.labelAdd;
    if (label) this.button.setAttribute('aria-label', label);
    const text = this.button.querySelector('.pw-wishlist-button__text');
    if (text instanceof HTMLElement) text.textContent = (saved ? text.dataset.textSaved : text.dataset.textAdd) || '';
  }
}

/**
 * Wishlist page: fetches each saved product's JSON and renders a simple card grid.
 * Unavailable or deleted products stay listed with a remove action.
 */
class PwWishlistPage extends HTMLElement {
  #controller = /** @type {AbortController | null} */ (null);

  connectedCallback() {
    this.#controller?.abort();
    this.#controller = new AbortController();
    document.addEventListener(EVENT, () => this.render(), { signal: this.#controller.signal });
    this.render();
  }

  disconnectedCallback() {
    this.#controller?.abort();
  }

  get t() {
    return this.dataset;
  }

  async render() {
    const grid = this.querySelector('[data-grid]');
    const empty = this.querySelector('[data-empty]');
    const blocked = this.querySelector('[data-blocked]');
    const count = this.querySelector('[data-count]');
    if (!grid || !empty) return;

    if (blocked) blocked.hidden = store.available;
    const handles = store.read();
    empty.hidden = handles.length > 0;
    grid.hidden = handles.length === 0;
    if (count) count.textContent = handles.length === 1 ? (this.t.countOne || '').replace('[count]', '1') : (this.t.countOther || '').replace('[count]', String(handles.length));

    const root = (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || '/';
    const token = Symbol('render');
    this.renderToken = token;
    const items = await Promise.all(handles.map(async (handle) => {
      try {
        const response = await fetch(`${root}products/${encodeURIComponent(handle)}.js`, { headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error(String(response.status));
        return { handle, product: await response.json() };
      } catch {
        return { handle, product: null };
      }
    }));
    if (this.renderToken !== token) return;
    grid.replaceChildren(...items.map((item) => this.card(item)));
  }

  /** @param {{handle: string, product: any}} item */
  card({ handle, product }) {
    const li = document.createElement('li');
    li.className = 'pw-wishlist-card';
    const money = (cents) => {
      try {
        return new Intl.NumberFormat(document.documentElement.lang || 'en-GB', { style: 'currency', currency: window.Shopify?.currency?.active || 'GBP' }).format(cents / 100);
      } catch {
        return (cents / 100).toFixed(2);
      }
    };

    if (product) {
      const link = document.createElement('a');
      link.href = product.url;
      link.className = 'pw-wishlist-card__media';
      if (product.featured_image) {
        const img = document.createElement('img');
        const src = String(product.featured_image).replace(/^\/\//, 'https://');
        img.src = `${src}${src.includes('?') ? '&' : '?'}width=600`;
        img.alt = product.title;
        img.width = 600;
        img.height = 600;
        img.loading = 'lazy';
        link.append(img);
      }
      const vendor = document.createElement('p');
      vendor.className = 'pw-card-vendor';
      vendor.textContent = product.vendor || '';
      const title = document.createElement('a');
      title.href = product.url;
      title.className = 'pw-wishlist-card__title';
      title.textContent = product.title;
      const price = document.createElement('p');
      price.className = 'pw-wishlist-card__price';
      price.textContent = product.available ? money(product.price) : this.t.unavailable || 'No longer available';
      li.append(link, vendor, title, price);
    } else {
      const title = document.createElement('p');
      title.className = 'pw-wishlist-card__title';
      title.textContent = this.t.unavailable || 'No longer available';
      li.append(title);
    }

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'pw-text-button';
    remove.textContent = this.t.removeLabel || 'Remove';
    remove.setAttribute('aria-label', `${this.t.removeLabel || 'Remove'}: ${product ? product.title : handle}`);
    remove.addEventListener('click', () => {
      store.write(store.read().filter((item) => item !== handle));
      announce(this.t.removedStatus || 'Removed from your wishlist.');
      const heading = this.querySelector('h1');
      if (heading instanceof HTMLElement) heading.focus();
    });
    li.append(remove);
    return li;
  }
}

if (!customElements.get('pw-wishlist-button')) customElements.define('pw-wishlist-button', PwWishlistButton);
if (!customElements.get('pw-wishlist-page')) customElements.define('pw-wishlist-page', PwWishlistPage);

document.addEventListener(EVENT, updateHeaderCount);
window.addEventListener('storage', (event) => event.key === KEY && updateHeaderCount());
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', updateHeaderCount);
else updateHeaderCount();
// Theme editor: header re-renders replace the count element.
document.addEventListener('shopify:section:load', updateHeaderCount);
