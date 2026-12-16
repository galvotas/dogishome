import { Component } from '@theme/component';
import { CartLinesUpdateEvent, CartErrorEvent } from '@shopify/events';

const ADDED_STATE_DURATION = 2200;

/**
 * Scroll-snap carousel used by the leash page gallery and review tracks.
 * Arrows move one slide; optional dots (or gallery thumbnails) jump to a slide.
 *
 * @typedef {object} LeashCarouselRefs
 * @property {HTMLElement} track - The scrolling list.
 * @property {HTMLElement[]} [slides] - Slides inside the track.
 * @property {HTMLButtonElement} [prev] - Previous button.
 * @property {HTMLButtonElement} [next] - Next button.
 * @property {HTMLButtonElement[]} [dots] - Dot or thumbnail buttons, one per slide.
 * @extends Component<LeashCarouselRefs>
 */
class LeashCarouselComponent extends Component {
  requiredRefs = ['track'];

  /** @type {AbortController | undefined} */
  #controller;

  /** @type {number} */
  #frame = 0;

  connectedCallback() {
    super.connectedCallback();
    this.#listen();
  }

  updatedCallback() {
    super.updatedCallback();
    this.#listen();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.#controller?.abort();
    cancelAnimationFrame(this.#frame);
  }

  #listen() {
    this.#controller?.abort();
    this.#controller = new AbortController();
    const { signal } = this.#controller;
    this.refs.track.addEventListener('scroll', () => this.#schedule(), { passive: true, signal });
    window.addEventListener('resize', () => this.#schedule(), { passive: true, signal });
    this.#update();
  }

  #schedule() {
    cancelAnimationFrame(this.#frame);
    this.#frame = requestAnimationFrame(() => this.#update());
  }

  /** @returns {number} Distance between two neighboring slides. */
  get #step() {
    const slides = this.refs.slides ?? [];
    const [first, second] = slides;
    if (!first) return 1;
    return second ? Math.abs(second.offsetLeft - first.offsetLeft) : first.offsetWidth;
  }

  get #index() {
    return Math.round(Math.abs(this.refs.track.scrollLeft) / this.#step);
  }

  get #maxIndex() {
    const track = this.refs.track;
    return Math.max(0, Math.round((track.scrollWidth - track.clientWidth) / this.#step));
  }

  #update() {
    const index = Math.min(this.#index, this.#maxIndex);
    if (this.refs.prev) this.refs.prev.disabled = index <= 0;
    if (this.refs.next) this.refs.next.disabled = index >= this.#maxIndex;
    for (const [i, dot] of (this.refs.dots ?? []).entries()) {
      dot.setAttribute('aria-current', i === index ? 'true' : 'false');
    }
  }

  /** @param {number} index */
  goTo(index) {
    const direction = getComputedStyle(this.refs.track).direction === 'rtl' ? -1 : 1;
    this.refs.track.scrollTo({ left: direction * index * this.#step, behavior: 'smooth' });
  }

  prev() {
    this.goTo(Math.max(0, this.#index - 1));
  }

  next() {
    this.goTo(Math.min(this.#maxIndex, this.#index + 1));
  }

  /** @param {Event} event */
  goToDot(event) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    this.goTo(Number(target.dataset.index) || 0);
  }
}

/**
 * Bundle picker for the leash page. Without JavaScript the form posts `id` and the
 * chosen bundle as `quantity`. With JavaScript it adds one line per chosen color.
 *
 * @typedef {object} LeashBundleRefs
 * @property {HTMLFormElement} form - The bundle form.
 * @property {HTMLButtonElement} submit - Add to cart button.
 * @property {HTMLElement} submitLabel - Button text.
 * @property {HTMLElement} [shipLine] - Shipping date line.
 * @property {HTMLElement} status - Live region for errors.
 * @extends Component<LeashBundleRefs>
 */
class LeashBundleComponent extends Component {
  requiredRefs = ['form', 'submit', 'submitLabel', 'status'];

  /** @type {ReturnType<typeof setTimeout> | undefined} */
  #addedTimer;

  connectedCallback() {
    super.connectedCallback();
    this.#renderShipDate();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearTimeout(this.#addedTimer);
  }

  #renderShipDate() {
    const line = this.refs.shipLine;
    const template = line?.dataset.template;
    if (!line || !template) return;
    const tomorrow = new Date(Date.now() + 864e5);
    const date = tomorrow.toLocaleDateString(document.documentElement.lang || undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    });
    line.textContent = template.replace('__DATE__', date);
  }

  /**
   * Updates the color name shown next to a leash row.
   * @param {Event} event
   */
  onChange(event) {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.dataset.color) return;
    const row = input.closest('fieldset');
    const name = row?.querySelector('[data-color-name]');
    if (name) name.textContent = input.dataset.color;
  }

  /** @returns {HTMLInputElement | null} */
  get #selectedBundle() {
    return this.refs.form.querySelector('input[name="quantity"]:checked');
  }

  /** @returns {{ id: number, quantity: number }[]} */
  #collectItems() {
    const bundle = this.#selectedBundle;
    const option = bundle?.closest('.leash-bundle__option');
    if (!bundle || !option) return [];

    /** @type {Map<number, number>} */
    const counts = new Map();
    for (const input of option.querySelectorAll('.leash-bundle__swatch-input:checked')) {
      if (!(input instanceof HTMLInputElement)) continue;
      const id = Number(input.value);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return [...counts].map(([id, quantity]) => ({ id, quantity }));
  }

  /** @param {SubmitEvent} event */
  async onSubmit(event) {
    const items = this.#collectItems();
    if (items.length === 0) return;
    event.preventDefault();

    const { submit, submitLabel, status } = this.refs;
    submit.disabled = true;
    submit.setAttribute('aria-busy', 'true');
    submitLabel.textContent = submitLabel.dataset.adding ?? submitLabel.textContent;
    status.textContent = '';

    const sectionIds = [...document.querySelectorAll('cart-items-component')]
      .map((element) => (element instanceof HTMLElement ? element.dataset.sectionId : undefined))
      .filter(Boolean);

    const deferred = CartLinesUpdateEvent.createPromise();
    this.dispatchEvent(
      new CartLinesUpdateEvent({
        action: 'add',
        context: 'product',
        lines: items.map(({ id, quantity }) => ({ merchandiseId: String(id), quantity })),
        promise: deferred.promise,
      })
    );

    try {
      const response = await fetch(Theme.routes.cart_add_url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ items, sections: sectionIds.join(',') }),
      });
      const data = await response.json();

      if (!response.ok || data.status) {
        throw new Error(data.description || data.message || 'Add to cart failed');
      }

      const cart = await fetch(`${Theme.routes.cart_url}.js`, { headers: { Accept: 'application/json' } }).then(
        (cartResponse) => cartResponse.json()
      );

      deferred.resolve({
        cart: CartLinesUpdateEvent.createCartFromAjaxResponse(cart),
        detail: {
          items: cart.items,
          source: 'leash-bundle-component',
          sourceId: this.dataset.sectionId,
          itemCount: items.reduce((total, item) => total + item.quantity, 0),
          productId: this.dataset.productId,
          sections: data.sections,
          didError: false,
        },
      });

      submitLabel.textContent = submitLabel.dataset.added ?? submitLabel.textContent;
      clearTimeout(this.#addedTimer);
      this.#addedTimer = setTimeout(() => {
        submitLabel.textContent = submitLabel.dataset.default ?? submitLabel.textContent;
      }, ADDED_STATE_DURATION);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deferred.reject(error);
      this.dispatchEvent(new CartErrorEvent({ error: message, code: 'SERVICE_UNAVAILABLE' }));
      status.textContent = message;
      submitLabel.textContent = submitLabel.dataset.default ?? submitLabel.textContent;
    } finally {
      submit.disabled = false;
      submit.removeAttribute('aria-busy');
    }
  }
}

if (!customElements.get('leash-carousel-component')) {
  customElements.define('leash-carousel-component', LeashCarouselComponent);
}

if (!customElements.get('leash-bundle-component')) {
  customElements.define('leash-bundle-component', LeashBundleComponent);
}
