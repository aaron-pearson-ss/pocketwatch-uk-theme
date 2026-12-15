import { CartLinesUpdateEvent } from '@shopify/events';

/**
 * Adds the gift wrap product to the basket as its own line and refreshes the cart icon.
 */
class PwGiftWrap extends HTMLElement {
  connectedCallback() {
    this.button = this.querySelector('button');
    this.button?.addEventListener('click', this.#add);
  }

  disconnectedCallback() {
    this.button?.removeEventListener('click', this.#add);
  }

  #add = async () => {
    const variantId = this.dataset.variantId;
    if (!variantId || this.dataset.added === 'true' || this.button.getAttribute('aria-busy') === 'true') return;

    const error = this.querySelector('[data-pw-gift-error]');
    error?.setAttribute('hidden', '');
    this.button.setAttribute('aria-busy', 'true');

    const deferred = CartLinesUpdateEvent.createPromise();
    this.dispatchEvent(
      new CartLinesUpdateEvent({
        action: 'add',
        context: 'product',
        lines: [{ merchandiseId: variantId, quantity: 1 }],
        promise: deferred.promise,
      })
    );

    try {
      const response = await fetch(window.Theme.routes.cart_add_url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ items: [{ id: Number(variantId), quantity: 1 }] }),
      });
      if (!response.ok) throw new Error(`Gift wrap add failed (${response.status})`);

      const cartResponse = await fetch(`${window.Theme.routes.cart_url}.js`, { headers: { Accept: 'application/json' } });
      const cart = await cartResponse.json();

      deferred.resolve({
        cart: CartLinesUpdateEvent.createCartFromAjaxResponse(cart),
        detail: { items: cart.items, source: 'pw-gift-wrap', itemCount: 1 },
      });

      this.dataset.added = 'true';
      this.querySelector('[data-pw-gift-label]')?.setAttribute('hidden', '');
      this.querySelector('[data-pw-gift-added]')?.removeAttribute('hidden');
    } catch (err) {
      deferred.reject(err);
      error?.removeAttribute('hidden');
    } finally {
      this.button.removeAttribute('aria-busy');
    }
  };
}

if (!customElements.get('pw-gift-wrap')) customElements.define('pw-gift-wrap', PwGiftWrap);
