import { CartLinesUpdateEvent } from '@shopify/events';

/**
 * Gift wrap on the product page.
 * Without choices, the button adds the gift wrap straight away.
 * With paper and bow choices, the button opens the choices and "Add gift wrap" adds the matching variant.
 */
class PwGiftWrap extends HTMLElement {
  connectedCallback() {
    this.toggle = this.querySelector('[data-pw-gift-toggle]');
    this.panel = this.querySelector('[data-pw-gift-choices]');
    this.addButton = this.querySelector('[data-pw-gift-add]');
    this.toggle?.addEventListener('click', this.#onToggle);
    this.addButton?.addEventListener('click', this.#onAdd);
  }

  disconnectedCallback() {
    this.toggle?.removeEventListener('click', this.#onToggle);
    this.addButton?.removeEventListener('click', this.#onAdd);
  }

  get #routes() {
    // Horizon declares `const Theme` in a classic script: a global binding, not a window property.
    // eslint-disable-next-line no-undef
    const routes = typeof Theme !== 'undefined' ? Theme.routes : window.Theme?.routes;
    return {
      add: routes?.cart_add_url || `${window.Shopify?.routes?.root || '/'}cart/add.js`,
      cart: routes?.cart_url || `${window.Shopify?.routes?.root || '/'}cart`,
    };
  }

  #onToggle = () => {
    if (this.dataset.added === 'true') return;
    if (!this.panel) {
      this.#add(this.dataset.variantId, this.toggle);
      return;
    }
    const open = this.panel.hasAttribute('hidden');
    this.panel.toggleAttribute('hidden', !open);
    this.toggle.setAttribute('aria-expanded', String(open));
    if (open) this.panel.querySelector('input:checked')?.focus();
  };

  #onAdd = () => {
    const selected = [];
    this.panel.querySelectorAll('input[data-pw-gift-option]:checked').forEach((input) => {
      selected[Number(input.dataset.pwGiftOption)] = input.value;
    });
    let variants = [];
    try {
      variants = JSON.parse(this.panel.querySelector('[data-pw-gift-variants]')?.textContent || '[]');
    } catch {
      variants = [];
    }
    const match = variants.find((v) => v.options.every((value, i) => value === selected[i]));
    if (!match || !match.available) {
      this.#showError('sold-out');
      return;
    }
    this.#add(String(match.id), this.addButton);
  };

  #showError(kind) {
    const error = this.querySelector('[data-pw-gift-error]');
    const message = this.querySelector(`[data-pw-gift-msg="${kind}"]`)?.innerHTML || '';
    if (!error) return;
    error.innerHTML = message;
    error.removeAttribute('hidden');
  }

  async #add(variantId, button) {
    if (!variantId || this.dataset.added === 'true' || button?.getAttribute('aria-busy') === 'true') return;

    this.querySelector('[data-pw-gift-error]')?.setAttribute('hidden', '');
    button?.setAttribute('aria-busy', 'true');

    const deferred = CartLinesUpdateEvent.createPromise();
    this.dispatchEvent(
      new CartLinesUpdateEvent({
        action: 'add',
        context: 'product',
        lines: [{ merchandiseId: variantId, quantity: 1 }],
        promise: deferred.promise,
      })
    );

    const routes = this.#routes;
    try {
      const response = await fetch(routes.add, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ items: [{ id: Number(variantId), quantity: 1 }] }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        const text = `${body.message || ''} ${body.description || ''}`.toLowerCase();
        const err = new Error(`Gift wrap add failed (${response.status})`);
        err.soldOut = /sold out|out of stock|inventory|available/.test(text);
        throw err;
      }

      const cart = await (await fetch(`${routes.cart}.js`, { headers: { Accept: 'application/json' } })).json();
      deferred.resolve({
        cart: CartLinesUpdateEvent.createCartFromAjaxResponse(cart),
        detail: { items: cart.items, source: 'pw-gift-wrap', itemCount: 1 },
      });

      this.dataset.added = 'true';
      this.panel?.setAttribute('hidden', '');
      this.toggle?.setAttribute('aria-expanded', 'false');
      this.querySelector('[data-pw-gift-label]')?.setAttribute('hidden', '');
      this.querySelector('[data-pw-gift-added]')?.removeAttribute('hidden');
    } catch (err) {
      deferred.reject(err);
      this.#showError(err?.soldOut ? 'sold-out' : 'error');
    } finally {
      button?.removeAttribute('aria-busy');
    }
  }
}

if (!customElements.get('pw-gift-wrap')) customElements.define('pw-gift-wrap', PwGiftWrap);
