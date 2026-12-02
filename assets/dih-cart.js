import { StandardEvents, CartLinesUpdateEvent } from '@shopify/events';

/**
 * Cart drawer helpers for snippets/dih-cart-drawer.liquid. The custom elements
 * talk to the surrounding <cart-items-component>, which owns cart changes and
 * re-rendering. The drawer helpers below keep the drawer open while lines are
 * edited, close it once the cart is empty, and close it on a click outside it.
 */

/**
 * @typedef {HTMLElement & {
 *   updateQuantity: (config: { line: number, quantity: number, action: string }) => Promise<void>
 * }} CartItemsElement
 */

/** @param {Element} element */
const cartItemsFor = (element) =>
  /** @type {CartItemsElement | null} */ (element.closest('cart-items-component'));

/**
 * The add-one-more nudge. "+ Add" opens a small picker set to the last bed's
 * options; "Add bed" adds one bed of the chosen variant through /cart/add.js and
 * announces it with CartLinesUpdateEvent, so cart-items-component re-renders
 * the drawer. A size the cart already holds keeps its dimensions property.
 */
class DihCartAdd extends HTMLElement {
  /** @type {{ sizeIndex: number, sizeDetails: Record<string, string>, variants: { id: number, available: boolean, options: string[] }[], i18n: Record<string, string> } | null} */
  #config = null;
  /** @type {AbortController | undefined} */
  #controller;
  #busy = false;

  connectedCallback() {
    this.#controller?.abort();
    this.#controller = new AbortController();
    const { signal } = this.#controller;
    this.addEventListener('click', this.#onClick, { signal });
    this.addEventListener('change', this.#onChange, { signal });
  }

  disconnectedCallback() {
    this.#controller?.abort();
  }

  get #cfg() {
    if (!this.#config) {
      try {
        this.#config = JSON.parse(this.querySelector('[data-dih-cart-add-config]')?.textContent || 'null');
      } catch {
        this.#config = null;
      }
    }
    return this.#config;
  }

  /** @param {MouseEvent} event */
  #onClick = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[data-dih-cart-add-toggle]')) this.#toggle();
    else if (target?.closest('[data-dih-cart-add-submit]')) this.#add();
  };

  #onChange = () => {
    // Re-read the config after a morph replaced it.
    this.#config = null;
    for (const fieldset of this.querySelectorAll('fieldset')) {
      const checked = fieldset.querySelector('input:checked');
      const label = fieldset.querySelector('[data-dih-cart-add-value]');
      if (checked instanceof HTMLInputElement && label) label.textContent = checked.value;
    }
    this.#updateSubmit();
  };

  #toggle() {
    const toggle = this.querySelector('[data-dih-cart-add-toggle]');
    const panel = this.querySelector('.dih-cart__add-panel');
    if (!(toggle instanceof HTMLElement) || !(panel instanceof HTMLElement)) return;
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    if (open) {
      this.#config = null;
      this.#updateSubmit();
      panel.querySelector('input:checked')?.focus?.({ preventScroll: true });
      panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  #selectedVariant() {
    const cfg = this.#cfg;
    if (!cfg) return null;
    /** @type {string[]} */
    const options = [];
    for (const input of this.querySelectorAll('input[data-dih-cart-add-option]:checked')) {
      if (input instanceof HTMLInputElement) options[Number(input.dataset.dihCartAddOption)] = input.value;
    }
    return cfg.variants.find((v) => v.options.every((value, i) => value === options[i])) || null;
  }

  #updateSubmit() {
    const button = this.querySelector('[data-dih-cart-add-submit]');
    if (!(button instanceof HTMLButtonElement)) return;
    const variant = this.#selectedVariant();
    const available = Boolean(variant?.available);
    button.disabled = !available || this.#busy;
    button.textContent = available ? this.#cfg?.i18n.add || '' : this.#cfg?.i18n.unavailable || '';
  }

  async #add() {
    const cfg = this.#cfg;
    const variant = this.#selectedVariant();
    if (!cfg || !variant?.available || this.#busy) return;

    const error = this.querySelector('[data-dih-cart-add-error]');
    if (error instanceof HTMLElement) error.hidden = true;

    /** @type {{ id: number, quantity: number, properties?: Record<string, string> }} */
    const item = { id: variant.id, quantity: 1 };
    const size = cfg.sizeIndex >= 0 ? variant.options[cfg.sizeIndex] : undefined;
    const detail = size ? cfg.sizeDetails[size] : undefined;
    if (detail) item.properties = { _dih_size: detail };

    const sectionIds = [...document.querySelectorAll('cart-items-component')]
      .map((el) => (el instanceof HTMLElement ? el.dataset.sectionId : ''))
      .filter(Boolean);

    this.#busy = true;
    this.#updateSubmit();
    const deferred = CartLinesUpdateEvent.createPromise();
    this.dispatchEvent(
      new CartLinesUpdateEvent({
        action: 'add',
        context: 'cart',
        lines: [{ merchandiseId: String(variant.id), quantity: 1 }],
        promise: deferred.promise,
      })
    );

    try {
      const response = await fetch(`${Theme.routes.cart_add_url}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ items: [item], sections: sectionIds.join(',') }),
      });
      const data = await response.json();
      const cart = await fetch(`${Theme.routes.cart_url}.js`).then((r) => r.json());
      if (!response.ok || data.status) {
        deferred.resolve({ cart: CartLinesUpdateEvent.createCartFromAjaxResponse(cart), detail: { didError: true, source: 'dih-cart-add' } });
        this.#showError(data.description || data.message || cfg.i18n.error);
        return;
      }
      deferred.resolve({
        cart: CartLinesUpdateEvent.createCartFromAjaxResponse(cart),
        detail: { items: data.items, sections: data.sections, source: 'dih-cart-add' },
      });
    } catch (err) {
      deferred.reject(err);
      this.#showError(cfg.i18n.error);
    } finally {
      this.#busy = false;
      if (this.isConnected) this.#updateSubmit();
    }
  }

  /** @param {string} message */
  #showError(message) {
    const error = this.querySelector('[data-dih-cart-add-error]');
    if (!(error instanceof HTMLElement)) return;
    error.textContent = message;
    error.hidden = false;
  }
}

/**
 * Removes a free gift line once no beds are left in the cart, so the gift is
 * never charged on its own. Rendered only in that state, with the gift's line number.
 */
class DihCartGiftCleanup extends HTMLElement {
  static observedAttributes = ['data-line'];

  /** @type {string | null} */
  #done = null;

  connectedCallback() {
    this.#run();
  }

  attributeChangedCallback() {
    if (this.isConnected) this.#run();
  }

  #run() {
    const line = Number(this.dataset.line);
    const key = `${line}`;
    if (!line || this.#done === key) return;

    const cartItems = cartItemsFor(this);
    if (typeof cartItems?.updateQuantity !== 'function') return;

    this.#done = key;
    // Let the morph that inserted this element finish before changing the cart again.
    requestAnimationFrame(() => {
      cartItems.updateQuantity({ line, quantity: 0, action: 'clear' }).catch(() => {
        this.#done = null;
      });
    });
  }
}

if (!customElements.get('dih-cart-add')) customElements.define('dih-cart-add', DihCartAdd);
if (!customElements.get('dih-cart-gift-cleanup')) customElements.define('dih-cart-gift-cleanup', DihCartGiftCleanup);

/** @returns {(HTMLElement & { close?: () => void, isOpen?: boolean }) | null} */
const cartDrawer = () => document.querySelector('theme-drawer#cart-drawer');

/**
 * Keeps the drawer open when a click inside it removes its own target.
 * cart-items-component removes a line during the click's capture phase, so by
 * the time the drawer's outside-click check runs the button is detached and the
 * click reads as "outside". A real backdrop click targets the connected dialog,
 * so a click on a detached element is stopped before that check. This covers
 * pointer and keyboard clicks alike.
 */
function guardDrawerClicks() {
  const drawer = cartDrawer();
  if (!drawer || drawer.dataset.dihClickGuard) return;
  drawer.dataset.dihClickGuard = 'true';

  drawer.addEventListener(
    'click',
    (event) => {
      const target = event.target;
      if (target instanceof Node && !target.isConnected) event.stopPropagation();
    },
    true
  );
}

/** Closes the drawer once a cart change leaves the cart empty. */
function closeWhenEmpty() {
  document.addEventListener(StandardEvents.cartLinesUpdate, (event) => {
    /** @type {Promise<any> | undefined} */
    const promise = /** @type {any} */ (event).promise;
    promise
      ?.then((result) => {
        const count = result?.cart?.totalQuantity ?? result?.detail?.itemCount;
        if (count === 0) {
          const drawer = cartDrawer();
          if (drawer?.hasAttribute('open')) drawer.close?.();
        }
      })
      .catch(() => {});
  });
}

/**
 * Closes the open drawer when the shopper clicks anywhere outside it. On wide
 * screens Horizon shows the drawer beside the page without a backdrop, so it
 * would otherwise stay open. Runs in the capture phase, before the clicked
 * control acts, so a click that opens the drawer (add to cart, the cart icon)
 * sees it still closed. Clicks on the drawer's own backdrop (the dialog itself)
 * are left to theme-drawer, and clicks inside other open dialogs are ignored.
 */
function closeOnOutsideClick() {
  document.addEventListener(
    'click',
    (event) => {
      const drawer = cartDrawer();
      if (!drawer?.hasAttribute('open')) return;

      const target = event.target;
      // A detached target was removed by the drawer's own controls (see guardDrawerClicks).
      if (!(target instanceof Element) || !target.isConnected) return;

      const panel = drawer.querySelector('dialog');
      if (!panel || panel.contains(target)) return;
      const otherDialog = target.closest('dialog[open]');
      if (otherDialog && otherDialog !== panel) return;
      // The cart icon keeps its own open/toggle behavior.
      if (target.closest('[aria-controls="cart-drawer"], dih-cart-button')) return;

      drawer.close?.();
    },
    true
  );
}

guardDrawerClicks();
closeWhenEmpty();
closeOnOutsideClick();
