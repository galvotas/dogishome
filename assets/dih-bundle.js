import { Component } from '@theme/component';
import { CartLinesUpdateEvent, CartErrorEvent } from '@shopify/events';
import { fetchConfig } from '@theme/utilities';
import { formatMoney } from '@theme/money-formatting';

/**
 * @typedef {{ value: string, short: string, inch: string, cm: string }} DihSize
 * @typedef {{ value: string, name: string, img: string, hex: string, best: boolean }} DihColor
 * @typedef {{ id: number, price: number, available: boolean, options: string[] }} DihVariant
 * @typedef {{ s: number, c: number }} DihBed
 * @typedef {{
 *   sizes: DihSize[], colors: DihColor[], variants: DihVariant[],
 *   sizePos: number, colorPos: number, defaultSize: number, defaultColor: number,
 *   defaultBundle: number, off: number[], multiplier: number,
 *   moneyFormat: string, currency: string, locale: string, shippingNote: string, giftId: number | null,
 *   i18n: Record<string, string>
 * }} DihBundleConfig
 */

/** Fired on the picker whenever the selection or totals change. */
export const BUNDLE_UPDATE_EVENT = 'dih:bundle-update';

const ADDED_MS = 2200;

/**
 * Bundle & save picker. Owns the bundle size, per-bed size and color state,
 * linked-bed behavior, live pricing, the selection summary and add to cart.
 *
 * Pricing (per README): each bed uses its variant price. A bundle of n beds
 * takes off[n-1] percent per bed, rounded to whole currency units. The
 * crossed-out "before" price is round(1-bed price x multiplier) per bed.
 * Bundle cards show the saving in money; the summary shows % under 50 units, otherwise money.
 *
 * @typedef {{
 *   config: HTMLScriptElement, form: HTMLFormElement,
 *   bundleInputs: HTMLInputElement[], cardPer: HTMLElement[], cardCompare: HTMLElement[],
 *   cardSave: HTMLElement[],
 *   bedsWrap?: HTMLElement, bedTabs?: HTMLButtonElement[], bedDots?: HTMLElement[], bedSizes?: HTMLElement[],
 *   sizeLabel: HTMLElement, sizeInputs: HTMLInputElement[], sizeLabels: HTMLElement[],
 *   colorLabel: HTMLElement, colorInputs: HTMLInputElement[], colorLabels: HTMLElement[], bestBadge?: HTMLElement,
 *   offLabel: HTMLElement, offText: HTMLElement, summaryRows: HTMLElement, rowTemplate: HTMLTemplateElement,
 *   totalCompare: HTMLElement, totalAmount: HTMLElement, totalSave: HTMLElement, priceStatus: HTMLElement,
 *   submit: HTMLButtonElement, ctaLabel: HTMLElement, shipLine?: HTMLElement, cartError: HTMLElement,
 *   guide?: HTMLDialogElement
 * }} DihBundleRefs
 * @extends {Component<DihBundleRefs>}
 */
class DihBundlePicker extends Component {
  requiredRefs = ['config', 'form', 'submit'];

  /** @type {DihBundleConfig} */
  #cfg;
  /** @type {{ n: number, beds: DihBed[], custom: boolean[], bed: number, added: boolean, busy: boolean }} */
  #state;
  /** @type {number | undefined} */
  #addedTimer;
  /** @type {AbortController | undefined} */
  #request;
  #interacted = false;

  connectedCallback() {
    super.connectedCallback();
    if (!this.#cfg) {
      this.#cfg = JSON.parse(this.refs.config.textContent || '{}');
      const c = this.#cfg;
      const bed = { s: c.defaultSize, c: c.defaultColor };
      this.#state = {
        n: c.defaultBundle || 1,
        beds: [{ ...bed }, { ...bed }, { ...bed }],
        custom: [false, false, false],
        bed: 0,
        added: false,
        busy: false,
      };
      // Respect a bundle radio restored by the browser (back/forward cache, autofill).
      const checked = this.refs.bundleInputs?.find((input) => input.checked);
      if (checked) this.#state.n = Number(checked.value);
    }
    this.#render();
  }

  updatedCallback() {
    super.updatedCallback();
    this.#render();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearTimeout(this.#addedTimer);
    this.#request?.abort();
  }

  /** Public: current state summary used by the sticky bar. */
  get summary() {
    return this.#summary();
  }

  /** Public: submits the bundle to the cart (used by the sticky bar). */
  addToCart() {
    this.refs.form.requestSubmit();
  }

  /** @param {Event} event */
  onBundleChange = (event) => {
    const input = /** @type {HTMLInputElement} */ (event.target);
    if (!(input instanceof HTMLInputElement)) return;
    const n = Number(input.value);
    this.#state.n = n;
    this.#state.bed = Math.min(this.#state.bed, n - 1);
    this.#interacted = true;
    this.#render();
  };

  /** @param {Event} event */
  onBedTab = (event) => {
    const tab = /** @type {HTMLElement | null} */ (/** @type {Element} */ (event.target).closest('[data-bed]'));
    if (!tab) return;
    this.#state.bed = Number(tab.dataset.bed);
    this.#render();
  };

  /** @param {Event} event */
  onSizeChange = (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    this.#setBed({ s: Number(input.value) });
  };

  /** @param {Event} event */
  onColorChange = (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    this.#setBed({ c: Number(input.value) });
  };

  openGuide = () => {
    this.refs.guide?.showModal();
  };

  closeGuide = () => {
    this.refs.guide?.close();
  };

  /** Closes the size guide when the backdrop (the dialog element itself) is clicked. @param {MouseEvent} event */
  onGuideClick = (event) => {
    if (event.target === this.refs.guide) this.closeGuide();
  };

  /** @param {SubmitEvent} event */
  handleSubmit = async (event) => {
    event.preventDefault();
    const st = this.#state;
    if (st.busy) return;

    const beds = st.beds.slice(0, st.n);
    const variants = beds.map((bed) => this.#variantFor(bed));
    if (variants.some((v) => !v || !v.available)) return;

    /** @type {Map<number, number>} */
    const grouped = new Map();
    for (const v of /** @type {DihVariant[]} */ (variants)) grouped.set(v.id, (grouped.get(v.id) || 0) + 1);
    // Size dimensions ride along as a hidden line property for the cart drawer.
    /** @type {Map<number, string>} */
    const sizeDetail = new Map();
    for (const bed of beds) {
      const variant = this.#variantFor(bed);
      const inch = this.#cfg.sizes[bed.s]?.inch;
      if (variant && inch) sizeDetail.set(variant.id, inch);
    }
    /** @type {{ id: number, quantity: number, properties?: Record<string, string> }[]} */
    const items = [...grouped].map(([id, quantity]) => {
      const inch = sizeDetail.get(id);
      return inch ? { id, quantity, properties: { _dih_size: inch } } : { id, quantity };
    });

    const sectionIds = [...document.querySelectorAll('cart-items-component')]
      .map((el) => (el instanceof HTMLElement ? el.dataset.sectionId : ''))
      .filter(Boolean);

    st.busy = true;
    this.refs.cartError.hidden = true;
    this.#request?.abort();
    this.#request = new AbortController();
    const { signal } = this.#request;

    // One free gift per order: add it only when the cart does not already hold it.
    const giftId = this.#cfg.giftId;
    if (giftId) {
      try {
        const current = await fetch(`${Theme.routes.cart_url}.js`, { signal }).then((r) => r.json());
        const hasGift = current.items?.some((/** @type {{ variant_id: number }} */ item) => item.variant_id === giftId);
        if (!hasGift) items.push({ id: giftId, quantity: 1, properties: { _dih_gift: 'true' } });
      } catch (error) {
        if (/** @type {Error} */ (error).name === 'AbortError') {
          st.busy = false;
          return;
        }
        items.push({ id: giftId, quantity: 1, properties: { _dih_gift: 'true' } });
      }
    }

    const deferred = CartLinesUpdateEvent.createPromise();
    this.dispatchEvent(
      new CartLinesUpdateEvent({
        action: 'add',
        context: 'product',
        lines: items.map((item) => ({ merchandiseId: String(item.id), quantity: item.quantity })),
        promise: deferred.promise,
      })
    );

    try {
      const response = await fetch(Theme.routes.cart_add_url, {
        ...fetchConfig('json', { body: JSON.stringify({ items, sections: sectionIds.join(',') }) }),
        signal,
      });
      const data = await response.json();
      const cart = await fetch(`${Theme.routes.cart_url}.js`, { signal }).then((r) => r.json());

      if (!response.ok || data.status) {
        const message = data.description || data.message || this.#cfg.i18n.error;
        this.dispatchEvent(new CartErrorEvent({ error: message, code: 'INVALID', detail: { description: message } }));
        deferred.resolve({
          cart: CartLinesUpdateEvent.createCartFromAjaxResponse(cart),
          detail: { didError: true, items: cart.items, source: 'dih-bundle-picker', itemCount: st.n },
        });
        this.#showError(message);
        return;
      }

      deferred.resolve({
        cart: CartLinesUpdateEvent.createCartFromAjaxResponse(cart),
        detail: {
          items: data.items,
          sections: data.sections,
          source: 'dih-bundle-picker',
          itemCount: st.n,
          productId: this.dataset.productId,
        },
      });

      clearTimeout(this.#addedTimer);
      st.added = true;
      this.#render();
      this.#addedTimer = window.setTimeout(() => {
        st.added = false;
        this.#render();
      }, ADDED_MS);
    } catch (error) {
      if (/** @type {Error} */ (error).name === 'AbortError') {
        deferred.reject(error);
        return;
      }
      deferred.reject(error);
      this.#showError(this.#cfg.i18n.error);
    } finally {
      st.busy = false;
    }
  };

  /** @param {string} message */
  #showError(message) {
    this.refs.cartError.textContent = message;
    this.refs.cartError.hidden = false;
  }

  /**
   * Bed 1 drives every bed the shopper has not edited. Editing bed 2 or 3
   * directly marks it custom so it keeps its own values.
   * @param {Partial<DihBed>} patch
   */
  #setBed(patch) {
    const st = this.#state;
    const i = this.#activeBed();
    if (i === 0) {
      st.beds = st.beds.map((bed, j) => (j === 0 || !st.custom[j] ? { ...bed, ...patch } : bed));
    } else {
      st.beds = st.beds.map((bed, j) => (j === i ? { ...bed, ...patch } : bed));
      st.custom = st.custom.map((custom, j) => (j === i ? true : custom));
    }
    this.#interacted = true;
    this.#render();
  }

  #activeBed() {
    return Math.min(this.#state.bed, this.#state.n - 1);
  }

  /** @param {DihBed} bed */
  #variantFor(bed) {
    const c = this.#cfg;
    const size = c.sizes[bed.s]?.value;
    const color = c.colors[bed.c]?.value;
    return c.variants.find((v) => v.options[c.sizePos] === size && v.options[c.colorPos] === color);
  }

  /** Price for a bed even when its exact variant is missing (falls back to the size's first variant). @param {DihBed} bed */
  #basePrice(bed) {
    const c = this.#cfg;
    const variant = this.#variantFor(bed) || c.variants.find((v) => v.options[c.sizePos] === c.sizes[bed.s]?.value);
    return variant ? variant.price : 0;
  }

  /** Rounds minor units to whole currency units. @param {number} cents */
  #whole(cents) {
    return Math.round(cents / 100) * 100;
  }

  /** @param {DihBed} bed @param {number} n */
  #bundlePrice(bed, n) {
    return this.#whole(this.#basePrice(bed) * (1 - (this.#cfg.off[n - 1] || 0) / 100));
  }

  /** @param {DihBed} bed */
  #beforePrice(bed) {
    return this.#whole(this.#basePrice(bed) * (this.#cfg.multiplier || 1));
  }

  /** @param {number} n */
  #totals(n) {
    const beds = this.#state.beds.slice(0, n);
    const total = beds.reduce((sum, bed) => sum + this.#bundlePrice(bed, n), 0);
    const compare = beds.reduce((sum, bed) => sum + this.#beforePrice(bed), 0);
    return { total, compare };
  }

  /** @param {number} cents */
  #money(cents) {
    const whole = cents % 100 === 0;
    let format = this.#cfg.moneyFormat || '${{amount}}';
    if (whole) {
      format = format
        .replace(/{{\s*amount\s*}}/g, '{{amount_no_decimals}}')
        .replace(/{{\s*amount_with_comma_separator\s*}}/g, '{{amount_no_decimals_with_comma_separator}}')
        .replace(/{{\s*amount_with_space_separator\s*}}/g, '{{amount_no_decimals_with_space_separator}}');
    }
    return formatMoney(cents, format, this.#cfg.currency || 'USD');
  }

  /** Savings label: a percentage under 50 currency units, money otherwise. @param {number} full @param {number} paid */
  #saveText(full, paid) {
    const diff = full - paid;
    if (full <= 0) return this.#money(0);
    return diff < 5000 ? `${Math.round((diff / full) * 100)}%` : this.#money(diff);
  }

  /** @param {string} key @param {Record<string, string | number>} [vars] */
  #t(key, vars = {}) {
    let text = this.#cfg.i18n[key] || '';
    for (const [name, value] of Object.entries(vars)) text = text.replaceAll(`[${name}]`, String(value));
    return text;
  }

  #shipDate() {
    const date = new Date(Date.now() + 864e5);
    let label;
    try {
      label = date.toLocaleDateString(this.#cfg.locale || undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    } catch {
      label = date.toDateString();
    }
    return (this.#cfg.shippingNote || '').replaceAll('[date]', label);
  }

  #summary() {
    const c = this.#cfg;
    const st = this.#state;
    const n = st.n;
    const beds = st.beds.slice(0, n);
    const { total, compare } = this.#totals(n);
    const first = beds[0];
    const text =
      n === 1
        ? `${c.sizes[first.s]?.inch || c.sizes[first.s]?.short} · ${c.colors[first.c]?.name}`
        : `${this.#t('beds', { count: n })} · ${beds.map((bed) => c.sizes[bed.s]?.short).join(', ')}`;
    const available = beds.every((bed) => this.#variantFor(bed)?.available);
    return {
      text,
      total: this.#money(total),
      compare: this.#money(compare),
      available,
      added: st.added,
      label: !available ? c.i18n.soldOut : st.added ? c.i18n.addedShort : c.i18n.addToCart,
    };
  }

  #render() {
    if (!this.#cfg || !this.#state) return;
    const c = this.#cfg;
    const st = this.#state;
    const refs = this.refs;
    const n = st.n;
    const bi = this.#activeBed();
    const cur = st.beds[bi];

    // Bundle cards
    refs.bundleInputs?.forEach((input, index) => {
      const k = index + 1;
      input.checked = Number(input.value) === n;
      const { total, compare } = this.#totals(k);
      setText(refs.cardPer?.[index], this.#money(this.#whole(total / k)));
      setText(refs.cardCompare?.[index], this.#money(this.#whole(compare / k)));
      setText(refs.cardSave?.[index], this.#t('save', { amount: this.#money(compare - total) }));
    });

    // Bed tabs
    if (refs.bedsWrap) refs.bedsWrap.hidden = n < 2;
    refs.bedTabs?.forEach((tab, i) => {
      tab.hidden = i >= n;
      tab.setAttribute('aria-pressed', String(i === bi));
      const bed = st.beds[i];
      if (refs.bedDots?.[i]) refs.bedDots[i].style.background = c.colors[bed.c]?.hex || '';
      setText(refs.bedSizes?.[i], c.sizes[bed.s]?.short);
    });

    // Size row
    const size = c.sizes[cur.s];
    setText(
      refs.sizeLabel,
      `${size?.inch || size?.short || ''} · ${this.#money(this.#bundlePrice(cur, n))}${n > 1 ? ` ${c.i18n.perBedSuffix}` : ''}`
    );
    refs.sizeInputs?.forEach((input, i) => {
      input.checked = i === cur.s;
      const v = this.#variantFor({ s: i, c: cur.c });
      toggleAttr(refs.sizeLabels?.[i], 'data-unavailable', !v || !v.available);
    });

    // Color row
    const color = c.colors[cur.c];
    setText(refs.colorLabel, color?.name);
    if (refs.bestBadge) refs.bestBadge.hidden = !color?.best;
    refs.colorInputs?.forEach((input, i) => {
      input.checked = i === cur.c;
      const v = this.#variantFor({ s: cur.s, c: i });
      toggleAttr(refs.colorLabels?.[i], 'data-unavailable', !v || !v.available);
    });

    // Summary
    if (refs.offLabel) refs.offLabel.hidden = n < 2;
    setText(refs.offText, this.#t('bundleOff', { count: n, off: c.off[n - 1] || 0 }));
    this.#renderRows();
    const { total, compare } = this.#totals(n);
    setText(refs.totalCompare, this.#money(compare));
    setText(refs.totalAmount, this.#money(total));
    const saved = this.#saveText(compare, total);
    setText(refs.totalSave, this.#t('youSave', { amount: saved }));
    if (this.#interacted) {
      setText(refs.priceStatus, this.#t('status', { total: this.#money(total), saved }));
    }

    // CTA
    const summary = this.#summary();
    refs.submit.disabled = !summary.available;
    setText(refs.ctaLabel, !summary.available ? c.i18n.soldOut : st.added ? c.i18n.added : c.i18n.addToCart);
    setText(refs.shipLine, this.#shipDate());

    this.dispatchEvent(new CustomEvent(BUNDLE_UPDATE_EVENT, { bubbles: true, detail: summary }));
  }

  /** Groups identical beds into one row ("2 beds · Charcoal grey" over "L · 35 × 47 in"). */
  #renderRows() {
    const c = this.#cfg;
    const { summaryRows, rowTemplate } = this.refs;
    if (!summaryRows || !rowTemplate) return;

    /** @type {Map<string, { bed: DihBed, q: number }>} */
    const groups = new Map();
    for (const bed of this.#state.beds.slice(0, this.#state.n)) {
      const key = `${bed.s}-${bed.c}`;
      const group = groups.get(key) || { bed, q: 0 };
      group.q += 1;
      groups.set(key, group);
    }

    const rows = [...groups.values()].map(({ bed, q }) => {
      const fragment = /** @type {DocumentFragment} */ (rowTemplate.content.cloneNode(true));
      const color = c.colors[bed.c];
      const size = c.sizes[bed.s];
      const img = fragment.querySelector('img');
      if (img) {
        if (color?.img) {
          img.src = color.img;
        } else {
          const swatch = document.createElement('span');
          swatch.className = img.className;
          swatch.style.background = color?.hex || '';
          img.replaceWith(swatch);
        }
      }
      setText(fragment.querySelector('.dih-summary__name'), `${q > 1 ? `${this.#t('beds', { count: q })} · ` : ''}${color?.name || ''}`);
      setText(fragment.querySelector('.dih-summary__detail'), [size?.short, size?.inch].filter(Boolean).join(' · '));
      return fragment;
    });
    summaryRows.replaceChildren(...rows);
  }
}

/**
 * Sticky add to cart bar. Shows once the picker's CTA has scrolled above the
 * viewport and mirrors the picker's summary and totals.
 *
 * @typedef {{ text: HTMLElement, compare: HTMLElement, total: HTMLElement, button: HTMLButtonElement, label: HTMLElement }} DihStickyRefs
 * @extends {Component<DihStickyRefs>}
 */
class DihStickyBar extends Component {
  requiredRefs = ['button'];

  /** @type {AbortController | undefined} */
  #controller;
  /** @type {IntersectionObserver | undefined} */
  #observer;

  connectedCallback() {
    super.connectedCallback();
    this.#controller?.abort();
    this.#controller = new AbortController();
    const { signal } = this.#controller;
    document.addEventListener(BUNDLE_UPDATE_EVENT, this.#onUpdate, { signal });

    const picker = this.#picker();
    const cta = picker?.querySelector('.dih-cta');
    if (picker instanceof DihBundlePicker) this.#apply(picker.summary);
    if (!cta) return;

    this.#observer?.disconnect();
    this.#observer = new IntersectionObserver(([entry]) => {
      if (!entry) return;
      const show = !entry.isIntersecting && entry.boundingClientRect.top < 0;
      this.#setVisible(show);
    });
    this.#observer.observe(cta);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.#controller?.abort();
    this.#observer?.disconnect();
    this.#setVisible(false);
  }

  onAdd = () => {
    const picker = this.#picker();
    if (picker instanceof DihBundlePicker) picker.addToCart();
  };

  #picker() {
    return document.querySelector(`#${CSS.escape(this.dataset.picker || '')}`) || document.querySelector('dih-bundle-picker');
  }

  /** @param {boolean} show */
  #setVisible(show) {
    this.toggleAttribute('data-visible', show);
    this.setAttribute('aria-hidden', String(!show));
    this.inert = !show;
    document.body.classList.toggle('dih-sticky-on', show);
  }

  /** @param {Event} event */
  #onUpdate = (event) => {
    if (!(event instanceof CustomEvent)) return;
    this.#apply(event.detail);
  };

  /** @param {{ text: string, total: string, compare: string, available: boolean, label: string }} summary */
  #apply(summary) {
    if (!summary) return;
    setText(this.refs.text, summary.text);
    setText(this.refs.total, summary.total);
    setText(this.refs.compare, summary.compare);
    setText(this.refs.label, summary.label);
    this.refs.button.disabled = !summary.available;
  }
}

/** @param {Element | null | undefined} el @param {string | undefined} value */
function setText(el, value) {
  if (el && el.textContent !== (value ?? '')) el.textContent = value ?? '';
}

/** @param {Element | null | undefined} el @param {string} name @param {boolean} on */
function toggleAttr(el, name, on) {
  el?.toggleAttribute(name, on);
}

if (!customElements.get('dih-bundle-picker')) customElements.define('dih-bundle-picker', DihBundlePicker);
if (!customElements.get('dih-sticky-bar')) customElements.define('dih-sticky-bar', DihStickyBar);
