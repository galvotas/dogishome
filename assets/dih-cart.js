import { StandardEvents } from '@shopify/events';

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
