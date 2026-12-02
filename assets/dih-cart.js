/**
 * Cart drawer helpers for snippets/dih-cart-drawer.liquid. Both talk to the
 * surrounding <cart-items-component>, which owns cart changes and re-rendering.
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
 * "+ Add" in the add-one-more nudge: raises the quantity of the last bed line by one.
 * The button carries the line number and the new quantity.
 */
class DihCartAdd extends HTMLElement {
  connectedCallback() {
    this.addEventListener('click', this.#onClick);
  }

  disconnectedCallback() {
    this.removeEventListener('click', this.#onClick);
  }

  /** @param {MouseEvent} event */
  #onClick = async (event) => {
    const button = event.target instanceof Element ? event.target.closest('button') : null;
    if (!(button instanceof HTMLButtonElement) || button.disabled) return;

    const line = Number(button.dataset.line);
    const quantity = Number(button.dataset.quantity);
    const cartItems = cartItemsFor(this);
    if (!line || !quantity || typeof cartItems?.updateQuantity !== 'function') return;

    button.disabled = true;
    try {
      await cartItems.updateQuantity({ line, quantity, action: 'change' });
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  };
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
