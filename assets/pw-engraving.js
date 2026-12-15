/**
 * Pocketwatch engraving editor.
 *
 * <pw-engraving> owns three things:
 *  1. The always-visible offer panel in the buy column.
 *  2. A native <dialog> editor with a live case-back preview.
 *  3. Three hidden inputs bound to the product form through the `form` attribute.
 *     They stay disabled (so nothing is submitted) until a valid engraving is saved.
 *
 * Draft and saved state are kept separate. Closing or Escape discards the draft only.
 * Messages live in memory for this page view; they are never written to URLs, storage or analytics.
 */

/** Shopify's storefront events, loaded lazily so the editor still works if they fail to load. */
const shopifyEvents = import('@shopify/events').catch(() => null);

/** @param {string} text */
function decodeEntities(text) {
  if (!text.includes('&')) return text;
  const area = document.createElement('textarea');
  area.innerHTML = text;
  return area.value;
}

/** Cart routes. Horizon declares `const Theme` in a classic script, so it is a global binding, not window.Theme. */
function pwRoutes() {
  // eslint-disable-next-line no-undef
  const routes = typeof Theme !== 'undefined' ? Theme.routes : window.Theme?.routes;
  const root = window.Shopify?.routes?.root || '/';
  return { add: routes?.cart_add_url || `${root}cart/add.js`, cart: routes?.cart_url || `${root}cart` };
}

const EVENT_PRODUCT_SELECT = 'shopify:product:select';
/** Smallest lettering scale before a line is reported as not fitting. */
const MIN_FIT_SCALE = 0.6;

/** @param {string} template @param {Record<string, string|number>} values */
function format(template, values) {
  return String(template || '').replace(/\[(\w+)\]/g, (match, key) => (key in values ? String(values[key]) : match));
}

/** Trim blank lines from the start and end while keeping blank lines between words. */
function messageFromLines(lines) {
  const copy = [...lines];
  while (copy.length && !copy[0].trim()) copy.shift();
  while (copy.length && !copy[copy.length - 1].trim()) copy.pop();
  return copy.join('\n');
}

class PwEngraving extends HTMLElement {
  /** @type {AbortController | null} */
  #controller = null;
  /** @type {{lines: string[], font: string, production: string, face: string} | null} */
  #saved = null;
  #opener = /** @type {HTMLElement | null} */ (null);
  #pendingIdea = '';
  #pendingRemove = false;

  connectedCallback() {
    // Theme editor re-renders can reconnect the element: always start from a clean listener set.
    this.#controller?.abort();
    this.#controller = new AbortController();
    const { signal } = this.#controller;

    const configEl = this.querySelector('[data-pw-engraving-config]');
    try {
      this.config = JSON.parse(configEl?.textContent || '{}');
    } catch (error) {
      console.error('Engraving config could not be read', error);
      return;
    }

    // Liquid's `t` filter HTML-escapes text (can't becomes can&#39;t); decode it once for textContent use.
    this.strings = Object.fromEntries(
      Object.entries(this.config.strings || {}).map(([key, value]) => [key, decodeEntities(String(value))])
    );
    this.dialog = /** @type {HTMLDialogElement} */ (this.querySelector('[data-dialog]'));
    this.linesWrap = this.querySelector('[data-lines]');
    this.inscription = this.querySelector('[data-inscription]');
    this.preview = this.querySelector('[data-preview]');
    this.fontSelect = /** @type {HTMLSelectElement} */ (this.querySelector('[data-font]'));
    this.ideaSelect = /** @type {HTMLSelectElement | null} */ (this.querySelector('[data-idea]'));
    this.saveButton = /** @type {HTMLButtonElement} */ (this.querySelector('[data-save]'));
    this.skipButton = /** @type {HTMLButtonElement} */ (this.querySelector('[data-skip]'));
    this.openButton = /** @type {HTMLButtonElement} */ (this.querySelector('[data-open]'));
    this.removeButton = /** @type {HTMLButtonElement} */ (this.querySelector('[data-remove]'));
    this.formError = this.querySelector('[data-form-error]');
    this.variantMessage = this.querySelector('[data-variant-message]');
    this.status = this.querySelector('[data-status]');
    this.savedWrap = this.querySelector('[data-saved]');
    this.savedText = this.querySelector('[data-saved-text]');
    this.savedFont = this.querySelector('[data-saved-font]');
    this.inputs = {
      message: /** @type {HTMLInputElement} */ (this.querySelector('[data-prop-message]')),
      font: /** @type {HTMLInputElement} */ (this.querySelector('[data-prop-font]')),
      layout: /** @type {HTMLInputElement} */ (this.querySelector('[data-prop-layout]')),
    };

    this.variantId = String(this.config.selectedVariant || '');
    this.#buildLines();
    this.#applyFace();

    this.openButton?.addEventListener('click', () => this.open(), { signal });
    this.removeButton?.addEventListener('click', () => this.#askRemove(), { signal });
    this.querySelector('[data-close]')?.addEventListener('click', () => this.close(), { signal });
    this.skipButton?.addEventListener('click', () => this.close(), { signal });
    this.saveButton?.addEventListener('click', () => this.save(), { signal });
    this.fontSelect?.addEventListener('change', () => this.#onDraftChange(), { signal });
    this.ideaSelect?.addEventListener('change', () => this.#onIdea(), { signal });
    this.dialog?.addEventListener('cancel', (event) => {
      event.preventDefault();
      this.close();
    }, { signal });
    this.dialog?.addEventListener('click', (event) => {
      if (event.target === this.dialog) this.close();
    }, { signal });

    // Revalidate when the shopper changes variant (chain, finish…).
    document.addEventListener(EVENT_PRODUCT_SELECT, (event) => this.#onProductSelect(event), { capture: true, signal });
    // Final guard: never submit an engraving that is invalid for the selected variant.
    document.addEventListener('submit', (event) => this.#onSubmit(event), { capture: true, signal });
    // Engraving charge: once the watch is in the basket with an engraving, add the charge line.
    shopifyEvents.then((events) => {
      if (events && !signal.aborted) {
        document.addEventListener(events.StandardEvents.cartLinesUpdate, this.#onCartLinesUpdate, { signal });
      }
    });

    this.#insertMobileLink(signal);
    this.#syncVariant();
  }

  disconnectedCallback() {
    this.#controller?.abort();
    document.documentElement.classList.remove('pw-scroll-locked');
  }

  /* ---------- Limits and variants ---------- */

  get limits() {
    const variant = this.config.variants?.[this.variantId];
    const limits = (variant && Array.isArray(variant.limits) && variant.limits.length ? variant.limits : this.config.limits) || [];
    const max = Math.max(1, Math.min(6, Number(this.config.maxLines) || limits.length || 6));
    return Array.from({ length: max }, (_, index) => Number(limits[index]) || Number(limits[limits.length - 1]) || 19);
  }

  get variantEligible() {
    const variant = this.config.variants?.[this.variantId];
    return variant ? variant.eligible !== false : true;
  }

  get form() {
    return /** @type {HTMLFormElement | null} */ (document.getElementById(this.dataset.formId || ''));
  }

  #currentVariantFromForm() {
    const input = this.form?.querySelector('input[name="id"]');
    return input instanceof HTMLInputElement ? input.value : '';
  }

  /** @param {Event} event */
  #onProductSelect(event) {
    const promise = /** @type {any} */ (event).promise;
    const done = () => setTimeout(() => this.#syncVariant(), 0);
    if (promise && typeof promise.then === 'function') promise.then(done, done);
    else setTimeout(done, 400);
  }

  #syncVariant() {
    const fromForm = this.#currentVariantFromForm();
    if (fromForm) this.variantId = fromForm;

    const eligible = this.variantEligible;
    this.openButton.disabled = !eligible;
    this.classList.toggle('pw-engrave--unavailable', !eligible);

    if (!eligible) {
      this.#setVariantMessage(this.#saved ? this.strings.variantIneligible : this.strings.unavailable);
      this.#setPropsEnabled(false);
      return;
    }

    if (this.#saved) {
      const problems = this.#validate(this.#saved.lines);
      if (problems.some(Boolean)) {
        this.#setVariantMessage(this.strings.variantRecheck);
        this.#setPropsEnabled(false);
        return;
      }
      this.#writeProps();
    }

    this.#setVariantMessage('');
  }

  /** @param {string} text */
  #setVariantMessage(text) {
    if (!this.variantMessage) return;
    this.variantMessage.textContent = text || '';
    this.variantMessage.hidden = !text;
  }

  /** @param {SubmitEvent} event */
  #onSubmit(event) {
    if (event.target !== this.form || !this.#saved) return;
    this.#syncVariant();
    const blocked = !this.variantMessage?.hidden;
    if (!blocked) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.#announce(this.strings.fixBeforeAdding);
    this.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    this.openButton?.focus({ preventScroll: true });
  }

  /* ---------- Engraving charge ---------- */

  #addingFee = false;

  /** @param {Event & {promise?: Promise<any>, action?: string, lines?: Array<{quantity: number}>, detail?: any}} event */
  #onCartLinesUpdate = (event) => {
    const feeVariantId = this.dataset.feeVariantId;
    if (!feeVariantId || !this.#saved || this.#addingFee) return;

    const target = event.target;
    const form = this.form;
    if (!(target instanceof Element) || !form || !target.contains(form)) return;

    const action = event.action ?? event.detail?.action;
    if (action && action !== 'add') return;

    const lines = event.lines ?? event.detail?.lines;
    const quantity = Math.max(1, Number(lines?.[0]?.quantity) || 1);

    event.promise
      ?.then((result) => {
        if (result?.detail?.didError) return;
        return this.#addFee(feeVariantId, quantity);
      })
      .catch(() => {});
  };

  /** @param {string} variantId @param {number} quantity */
  async #addFee(variantId, quantity) {
    const events = await shopifyEvents;
    if (!events) return;
    const { CartLinesUpdateEvent } = events;
    this.#addingFee = true;
    const deferred = CartLinesUpdateEvent.createPromise();
    this.dispatchEvent(
      new CartLinesUpdateEvent({
        action: 'add',
        context: 'product',
        lines: [{ merchandiseId: variantId, quantity }],
        promise: deferred.promise,
      })
    );

    try {
      const response = await fetch(pwRoutes().add, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          items: [{ id: Number(variantId), quantity, properties: { 'Engraving for': this.dataset.productTitle || '' } }],
        }),
      });
      if (!response.ok) throw new Error(`Engraving charge could not be added (${response.status})`);

      const cart = await (await fetch(`${pwRoutes().cart}.js`, { headers: { Accept: 'application/json' } })).json();
      deferred.resolve({
        cart: CartLinesUpdateEvent.createCartFromAjaxResponse(cart),
        detail: { items: cart.items, source: 'pw-engraving', itemCount: quantity },
      });
    } catch (error) {
      console.error(error);
      deferred.reject(error);
    } finally {
      this.#addingFee = false;
    }
  }

  /* ---------- Editor ---------- */

  #buildLines() {
    if (!this.linesWrap) return;
    this.linesWrap.replaceChildren();
    const baseId = `${this.dialog?.id || 'pw-engraving'}-line`;
    this.limits.forEach((limit, index) => {
      const field = document.createElement('div');
      field.className = 'pw-engrave-line';

      const label = document.createElement('label');
      label.htmlFor = `${baseId}-${index}`;
      label.className = 'pw-engrave-line__label';
      label.textContent = format(this.strings.lineLabel, { number: index + 1 });

      const counter = document.createElement('span');
      counter.className = 'pw-engrave-line__count';
      counter.id = `${baseId}-${index}-count`;

      const input = document.createElement('input');
      input.type = 'text';
      input.id = `${baseId}-${index}`;
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.dataset.limit = String(limit);
      input.dataset.index = String(index);
      input.setAttribute('aria-describedby', `${counter.id} ${baseId}-${index}-error`);
      input.setAttribute('enterkeyhint', index === this.limits.length - 1 ? 'done' : 'next');
      input.addEventListener('input', () => this.#onDraftChange());
      input.addEventListener('paste', (event) => this.#onPaste(event, input));
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        const next = this.linesWrap?.querySelector(`input[data-index="${index + 1}"]`);
        if (next instanceof HTMLInputElement) next.focus();
        else this.saveButton?.focus();
      });

      const error = document.createElement('p');
      error.className = 'pw-engrave-line__error';
      error.id = `${baseId}-${index}-error`;
      error.hidden = true;

      const top = document.createElement('div');
      top.className = 'pw-engrave-line__top';
      top.append(label, counter);
      field.append(top, input, error);
      this.linesWrap.append(field);
    });
    this.lineInputs = /** @type {HTMLInputElement[]} */ ([...this.linesWrap.querySelectorAll('input')]);
  }

  /**
   * Multi-line paste fills the following lines. Nothing is ever silently cut:
   * overlong text stays visible with an error so the shopper can edit it.
   * @param {ClipboardEvent} event @param {HTMLInputElement} input
   */
  #onPaste(event, input) {
    const text = event.clipboardData?.getData('text') ?? '';
    if (!/[\r\n]/.test(text)) return;
    event.preventDefault();
    const parts = text.replace(/\r\n?/g, '\n').split('\n');
    const start = Number(input.dataset.index);
    const inputs = this.lineInputs || [];
    parts.forEach((part, offset) => {
      const target = inputs[start + offset];
      if (target) target.value = offset === 0 ? input.value.slice(0, input.selectionStart ?? input.value.length) + part : part;
    });
    if (start + parts.length > inputs.length) {
      this.#showFormError(format(this.strings.pastedTooLong, { count: inputs.length }));
    }
    this.#onDraftChange({ keepFormError: start + parts.length > inputs.length });
  }

  #readDraft() {
    return (this.lineInputs || []).map((input) => input.value);
  }

  /** @param {string[]} lines */
  #writeDraft(lines) {
    (this.lineInputs || []).forEach((input, index) => {
      input.value = lines[index] || '';
    });
  }

  #selectedFontOption() {
    return this.fontSelect?.selectedOptions[0] || null;
  }

  #applyFace() {
    const face = this.#selectedFontOption()?.dataset.face || 'serif';
    this.preview?.setAttribute('data-face', face);
  }

  /**
   * Returns one error message (or '') per line.
   * @param {string[]} lines
   */
  #validate(lines) {
    const limits = this.limits;
    const allowed = new Set([' ', ...(this.config.punctuation || '')]);
    return limits.map((limit, index) => {
      const value = lines[index] || '';
      const chars = [...value];
      const bad = chars.filter((char) => !/[\p{L}\p{M}\p{N}]/u.test(char) && !allowed.has(char));
      if (bad.length) return format(this.strings.badChars, { chars: [...new Set(bad)].join(' ') });
      if (chars.length > limit) return format(this.strings.tooLong, { limit, over: chars.length - limit });
      return '';
    }).concat(lines.slice(limits.length).some((line) => line.trim()) ? [this.strings.blank] : []);
  }

  /** @param {{keepFormError?: boolean}} [options] */
  #onDraftChange(options = {}) {
    this.#applyFace();
    const lines = this.#readDraft();
    this.#renderPreview(lines);
    const errors = this.#validate(lines);
    const fitErrors = this.#measureFit();

    (this.lineInputs || []).forEach((input, index) => {
      const limit = Number(input.dataset.limit);
      const length = [...input.value].length;
      const counter = this.linesWrap?.querySelector(`#${CSS.escape(input.id)}-count`);
      if (counter) counter.textContent = format(this.strings.count, { used: length, max: limit });
      counter?.classList.toggle('is-over', length > limit);

      const message = errors[index] || (fitErrors[index] ? this.strings.noFit : '');
      const error = this.linesWrap?.querySelector(`#${CSS.escape(input.id)}-error`);
      if (error) {
        error.textContent = message;
        error.hidden = !message;
      }
      input.setAttribute('aria-invalid', message ? 'true' : 'false');
    });

    const hasText = lines.some((line) => line.trim());
    const valid = hasText && !errors.some(Boolean) && !fitErrors.some(Boolean);
    this.saveButton.disabled = !valid;
    if (!options.keepFormError) this.#showFormError('');
    this.#clearIdeaPrompt();
  }

  /** @param {string[]} lines */
  #renderPreview(lines) {
    if (!this.inscription) return;
    const rows = lines.map((line) => {
      const row = document.createElement('span');
      row.className = 'pw-engrave-preview__line';
      row.textContent = line;
      return row;
    });
    // Keep every position so blank lines centre exactly as they will be engraved,
    // but drop trailing empty positions after the last written line.
    let last = rows.length - 1;
    while (last >= 0 && !lines[last].trim()) last -= 1;
    let first = 0;
    while (first < lines.length && !lines[first].trim()) first += 1;
    this.inscription.replaceChildren(...rows.slice(Math.min(first, last + 1), last + 1));
    this.#autoFit();

    const summary = this.querySelector('[data-preview-summary]');
    if (summary) summary.textContent = messageFromLines(lines).replace(/\n/g, ', ');
  }

  /**
   * Scales the lettering down (to a floor) so the longest line fits the safe width,
   * as the engraving machine does. Lines that still overflow at the floor are flagged.
   */
  #autoFit() {
    const text = /** @type {HTMLElement | null} */ (this.inscription);
    if (!text) return;
    text.style.setProperty('--pw-fit', '1');
    if (!this.dialog?.open) return;
    const safeWidth = text.clientWidth;
    if (!safeWidth) return;
    let widest = 0;
    for (const row of text.children) widest = Math.max(widest, /** @type {HTMLElement} */ (row).scrollWidth);
    if (widest > safeWidth) {
      const fit = Math.max(MIN_FIT_SCALE, (safeWidth / widest) * 0.98);
      text.style.setProperty('--pw-fit', fit.toFixed(3));
    }
  }

  /** Flags lines that overflow the safe engraving width in the current lettering. */
  #measureFit() {
    const result = (this.lineInputs || []).map(() => false);
    if (!this.inscription || !this.dialog?.open) return result;
    const safeWidth = this.inscription.clientWidth;
    if (!safeWidth) return result;
    const rows = /** @type {HTMLElement[]} */ ([...this.inscription.children]);
    const lines = this.#readDraft();
    let first = 0;
    while (first < lines.length && !lines[first].trim()) first += 1;
    rows.forEach((row, offset) => {
      if (row.scrollWidth > safeWidth + 1) result[first + offset] = true;
    });
    return result;
  }

  /**
   * Places an idea's lines in the line boxes where each one fits, as close to the centre as possible.
   * @param {string[]} ideaLines
   */
  #fitIdea(ideaLines) {
    const limits = this.limits;
    const lines = (ideaLines || []).map((line) => String(line).replace(/\r/g, '').trim()).filter(Boolean).slice(0, limits.length);
    const slots = limits.length - lines.length;
    const centre = slots / 2;
    const starts = Array.from({ length: slots + 1 }, (_, i) => i).sort((a, b) => Math.abs(a - centre) - Math.abs(b - centre));
    const start = starts.find((s) => lines.every((line, i) => [...line].length <= limits[s + i])) ?? Math.floor(centre);
    return limits.map((_, index) => lines[index - start] || '');
  }

  #onIdea() {
    const name = this.ideaSelect?.value;
    if (!name) return;
    const idea = (this.config.occasions || []).find((item) => item.name === name);
    if (!idea) return;
    const current = this.#readDraft();
    const proposed = this.#fitIdea(idea.lines);
    const hasDraft = current.some((line) => line.trim());
    const differs = current.join('\n') !== proposed.join('\n');
    if (hasDraft && differs) {
      this.#pendingIdea = name;
      this.#showIdeaPrompt(name);
      return;
    }
    this.#writeDraft(proposed);
    this.#onDraftChange();
  }

  /** @param {string} name */
  #showIdeaPrompt(name) {
    this.#clearIdeaPrompt();
    const prompt = document.createElement('div');
    prompt.className = 'pw-inline-confirm';
    prompt.dataset.ideaPrompt = '';
    prompt.setAttribute('role', 'alert');
    const text = document.createElement('p');
    text.textContent = format(this.strings.overwrite, { occasion: name });
    const yes = document.createElement('button');
    yes.type = 'button';
    yes.className = 'pw-button pw-button--secondary';
    yes.textContent = this.dataset.replaceLabel || 'Replace';
    const no = document.createElement('button');
    no.type = 'button';
    no.className = 'pw-text-button';
    no.textContent = this.dataset.keepLabel || 'Keep my message';
    yes.addEventListener('click', () => {
      const idea = (this.config.occasions || []).find((item) => item.name === this.#pendingIdea);
      if (idea) this.#writeDraft(this.#fitIdea(idea.lines));
      this.#pendingIdea = '';
      this.#onDraftChange();
      this.lineInputs?.[0]?.focus();
    });
    no.addEventListener('click', () => {
      this.#pendingIdea = '';
      if (this.ideaSelect) this.ideaSelect.value = '';
      this.#clearIdeaPrompt();
      this.ideaSelect?.focus();
    });
    prompt.append(text, yes, no);
    this.ideaSelect?.closest('.pw-field')?.after(prompt);
    yes.focus();
  }

  #clearIdeaPrompt() {
    this.querySelector('[data-idea-prompt]')?.remove();
  }

  /** @param {string} message */
  #showFormError(message) {
    if (!this.formError) return;
    this.formError.textContent = message;
    this.formError.hidden = !message;
  }

  open() {
    if (!this.dialog || !this.variantEligible) return;
    this.#opener = /** @type {HTMLElement} */ (document.activeElement);
    this.#buildLines();
    this.#writeDraft(this.#saved ? this.#saved.lines : []);
    if (this.fontSelect) {
      const wanted = this.#saved?.font;
      const option = [...this.fontSelect.options].find((item) => item.value === wanted);
      this.fontSelect.value = option ? option.value : this.fontSelect.options[0]?.value || '';
    }
    if (this.ideaSelect) this.ideaSelect.value = '';
    if (this.skipButton) this.skipButton.hidden = Boolean(this.#saved);
    this.#showFormError('');
    this.#clearIdeaPrompt();

    document.documentElement.classList.add('pw-scroll-locked');
    this.dialog.showModal();
    this.#onDraftChange();
    // Fonts may still be loading: re-measure once they are ready.
    document.fonts?.ready.then(() => this.dialog?.open && this.#onDraftChange());
    const firstEmpty = this.lineInputs?.find((input) => !input.value) || this.lineInputs?.[0];
    (this.ideaSelect && !this.#saved ? this.ideaSelect : firstEmpty)?.focus();
  }

  close() {
    if (!this.dialog?.open) return;
    this.dialog.close();
    document.documentElement.classList.remove('pw-scroll-locked');
    (this.#opener && this.#opener.isConnected ? this.#opener : this.openButton)?.focus();
  }

  save() {
    const lines = this.#readDraft().map((line) => line.replace(/[\r\n]/g, ''));
    const errors = this.#validate(lines);
    const fit = this.#measureFit();
    if (!lines.some((line) => line.trim())) {
      this.#showFormError(this.strings.blank);
      return;
    }
    if (errors.some(Boolean) || fit.some(Boolean)) {
      this.#onDraftChange();
      return;
    }
    const option = this.#selectedFontOption();
    this.#saved = {
      lines,
      font: option?.value || '',
      production: option?.dataset.production || option?.value || '',
      face: option?.dataset.face || 'serif',
    };
    this.#renderSaved();
    this.#syncVariant();
    this.close();
    this.#announce(this.strings.saved);
  }

  #askRemove() {
    if (!this.#saved) return;
    if (this.#pendingRemove) return;
    this.#pendingRemove = true;
    const prompt = document.createElement('div');
    prompt.className = 'pw-inline-confirm';
    prompt.setAttribute('role', 'alert');
    const text = document.createElement('p');
    text.textContent = this.strings.confirmRemove;
    const yes = document.createElement('button');
    yes.type = 'button';
    yes.className = 'pw-button pw-button--secondary';
    yes.textContent = this.dataset.removeLabel || this.removeButton?.textContent?.trim() || 'Remove';
    const no = document.createElement('button');
    no.type = 'button';
    no.className = 'pw-text-button';
    no.textContent = this.dataset.keepEngravingLabel || 'Keep engraving';
    const finish = () => {
      prompt.remove();
      this.#pendingRemove = false;
    };
    yes.addEventListener('click', () => {
      finish();
      this.remove_();
      this.openButton?.focus();
    });
    no.addEventListener('click', () => {
      finish();
      this.removeButton?.focus();
    });
    prompt.append(text, yes, no);
    this.querySelector('.pw-engrave__actions')?.after(prompt);
    no.focus();
  }

  /** Clears the saved engraving and every submitted field. */
  remove_() {
    this.#saved = null;
    this.#renderSaved();
    this.#setPropsEnabled(false);
    this.#syncVariant();
    this.#announce(this.strings.removed);
  }

  #renderSaved() {
    const saved = this.#saved;
    if (this.savedWrap) this.savedWrap.hidden = !saved;
    if (this.savedText) {
      this.savedText.textContent = saved ? messageFromLines(saved.lines) : '';
      this.savedText.setAttribute('data-face', saved?.face || 'serif');
    }
    if (this.savedFont) this.savedFont.textContent = saved ? saved.font : '';
    if (this.openButton) this.openButton.textContent = saved ? this.strings.edit : this.strings.add;
    if (this.removeButton) this.removeButton.hidden = !saved;
    this.classList.toggle('pw-engrave--saved', Boolean(saved));
  }

  #writeProps() {
    const saved = this.#saved;
    if (!saved) {
      this.#setPropsEnabled(false);
      return;
    }
    this.inputs.message.value = messageFromLines(saved.lines);
    this.inputs.font.value = saved.production;
    this.inputs.layout.value = saved.lines.map((line, index) => `${index + 1}: ${line}`).join('\n');
    this.#setPropsEnabled(true);
  }

  /** @param {boolean} enabled */
  #setPropsEnabled(enabled) {
    Object.values(this.inputs).forEach((input) => {
      if (!input) return;
      input.disabled = !enabled;
      if (!enabled) input.value = '';
    });
  }

  /** @param {string} message */
  #announce(message) {
    if (!this.status) return;
    this.status.textContent = '';
    requestAnimationFrame(() => {
      if (this.status) this.status.textContent = message || '';
    });
  }

  /**
   * On phones, if a tall gallery pushes the offer below the first screen, add a small
   * link just below the gallery that opens the same editor.
   * @param {AbortSignal} signal
   */
  #insertMobileLink(signal) {
    const section = this.closest('.shopify-section') || document;
    const media = section.querySelector('.product-information__media');
    if (!media || media.querySelector('[data-pw-engrave-jump]')) return;
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'pw-engrave-jump';
    link.dataset.pwEngraveJump = '';
    link.textContent = this.querySelector('.pw-engrave__heading')?.textContent?.trim() || '';
    link.addEventListener('click', () => this.open(), { signal });
    const update = () => {
      const top = this.getBoundingClientRect().top + window.scrollY;
      link.hidden = !(window.innerWidth < 750 && top > window.innerHeight * 0.9) || !this.variantEligible;
    };
    media.append(link);
    signal.addEventListener('abort', () => link.remove());
    update();
    window.addEventListener('resize', update, { signal, passive: true });
  }
}

if (!customElements.get('pw-engraving')) customElements.define('pw-engraving', PwEngraving);
