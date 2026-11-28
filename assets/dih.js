import { Component } from '@theme/component';
import { StandardEvents } from '@shopify/events';

/**
 * Scroll-snap carousel with prev/next arrows and optional dots.
 * One arrow press or dot tap moves exactly one card; arrows disable at the ends.
 *
 * @typedef {{ track: HTMLElement, prev?: HTMLButtonElement, next?: HTMLButtonElement, dots?: HTMLElement }} DihCarouselRefs
 * @extends {Component<DihCarouselRefs>}
 */
class DihCarousel extends Component {
  requiredRefs = ['track'];

  #index = 0;
  #max = 0;
  #raf = 0;
  /** @type {ResizeObserver | undefined} */
  #resize;
  /** @type {AbortController | undefined} */
  #controller;

  connectedCallback() {
    super.connectedCallback();
    this.#bind();
  }

  updatedCallback() {
    super.updatedCallback();
    this.#bind();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.#resize?.disconnect();
    this.#controller?.abort();
    cancelAnimationFrame(this.#raf);
  }

  /** Binds scroll and resize listeners to the current track (idempotent across re-renders). */
  #bind() {
    this.#controller?.abort();
    this.#controller = new AbortController();
    this.refs.track.addEventListener('scroll', this.onScroll, { passive: true, signal: this.#controller.signal });
    this.#resize?.disconnect();
    this.#resize = new ResizeObserver(() => this.#measure());
    this.#resize.observe(this.refs.track);
    this.#measure();
  }

  onScroll = () => {
    cancelAnimationFrame(this.#raf);
    this.#raf = requestAnimationFrame(() => this.#measure());
  };

  prev = () => this.goTo(this.#index - 1);

  next = () => this.goTo(this.#index + 1);

  /** @param {Event} event */
  onDot = (event) => {
    const dot = /** @type {HTMLElement} */ (event.target);
    this.goTo(Number(dot.dataset.index));
  };

  /** @param {number} index */
  goTo(index) {
    const track = this.refs.track;
    const i = Math.max(0, Math.min(this.#max, index));
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    track.scrollTo({ left: i * this.#step() * this.#dir(), behavior: reduce ? 'auto' : 'smooth' });
  }

  #dir() {
    return getComputedStyle(this).direction === 'rtl' ? -1 : 1;
  }

  #cards() {
    return [...this.refs.track.children].filter((el) => el instanceof HTMLElement && el.offsetParent !== null);
  }

  #step() {
    const [a, b] = this.#cards();
    if (!a) return 1;
    return b ? Math.abs(b.offsetLeft - a.offsetLeft) || a.offsetWidth : a.offsetWidth;
  }

  #measure() {
    const track = this.refs.track;
    const step = this.#step();
    const max = Math.max(0, Math.round((track.scrollWidth - track.clientWidth) / step));
    const index = Math.min(max, Math.round(Math.abs(track.scrollLeft) / step));
    const maxChanged = max !== this.#max || !this.refs.dots?.childElementCount;
    this.#max = max;
    this.#index = index;

    if (this.refs.prev) this.refs.prev.disabled = index <= 0;
    if (this.refs.next) this.refs.next.disabled = index >= max;

    const dots = this.refs.dots;
    if (!dots) return;
    if (maxChanged) {
      const label = dots.dataset.label || 'Slide [n]';
      dots.replaceChildren(
        ...Array.from({ length: max + 1 }, (_, j) => {
          const dot = document.createElement('button');
          dot.type = 'button';
          dot.className = 'dih-carousel__dot';
          dot.dataset.index = String(j);
          dot.setAttribute('on:click', '/onDot');
          dot.setAttribute('aria-label', label.replace('[n]', String(j + 1)));
          return dot;
        })
      );
    }
    dots.hidden = max === 0;
    [...dots.children].forEach((dot, j) => dot.setAttribute('aria-current', String(j === index)));
  }
}

/**
 * Product media gallery: one main image at a time with prev/next and thumbnails.
 *
 * @typedef {{ slides?: HTMLElement[], thumbs?: HTMLButtonElement[] }} DihGalleryRefs
 * @extends {Component<DihGalleryRefs>}
 */
class DihGallery extends Component {
  #index = 0;

  prev = () => this.#show(this.#index - 1);

  next = () => this.#show(this.#index + 1);

  /** @param {Event} event */
  select = (event) => {
    const thumb = /** @type {HTMLElement} */ (event.target);
    this.#show(Number(thumb.dataset.index));
  };

  /** @param {number} index */
  #show(index) {
    const slides = this.refs.slides || [];
    if (!slides.length) return;
    const i = (index + slides.length) % slides.length;
    this.#index = i;
    slides.forEach((slide, j) => {
      slide.hidden = j !== i;
      if (j === i) slide.querySelector('img')?.setAttribute('loading', 'eager');
    });
    this.refs.thumbs?.forEach((thumb, j) => thumb.setAttribute('aria-current', String(j === i)));
    this.refs.thumbs?.[i]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

/**
 * Header cart button: opens the cart drawer when present (otherwise follows
 * the /cart link) and keeps the count badge in sync with cart events.
 *
 * @typedef {{ count: HTMLElement }} DihCartButtonRefs
 * @extends {Component<DihCartButtonRefs>}
 */
class DihCartButton extends Component {
  /** @type {AbortController | undefined} */
  #controller;

  connectedCallback() {
    super.connectedCallback();
    this.#controller?.abort();
    this.#controller = new AbortController();
    document.addEventListener(StandardEvents.cartLinesUpdate, this.#onCartUpdate, { signal: this.#controller.signal });
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.#controller?.abort();
  }

  /** @param {MouseEvent} event */
  open = (event) => {
    /** @type {(HTMLElement & { open?: () => void }) | null} */
    const drawer = document.querySelector('theme-drawer#cart-drawer');
    if (!drawer?.open) return;
    event.preventDefault();
    drawer.open();
  };

  /** @param {Event & { promise?: Promise<any> }} event */
  #onCartUpdate = (event) => {
    event.promise
      ?.then(({ cart, detail }) => {
        const count = cart?.totalQuantity ?? detail?.itemCount ?? 0;
        this.#render(count);
      })
      .catch(() => {});
  };

  /** @param {number} count */
  #render(count) {
    const badge = this.refs.count;
    if (!badge) return;
    badge.textContent = count > 99 ? '99+' : String(count);
    badge.hidden = count === 0;
    const label = count === 0 ? this.dataset.labelEmpty : (this.dataset.labelCount || '').replace('[count]', String(count));
    if (label) this.querySelector('a')?.setAttribute('aria-label', label);
  }
}

/**
 * Countdown to local midnight for the announcement bar.
 *
 * @typedef {{ h: HTMLElement, m: HTMLElement, s: HTMLElement }} DihCountdownRefs
 * @extends {Component<DihCountdownRefs>}
 */
class DihCountdown extends Component {
  #timer = 0;

  connectedCallback() {
    super.connectedCallback();
    clearInterval(this.#timer);
    this.#tick();
    this.#timer = window.setInterval(() => this.#tick(), 1000);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearInterval(this.#timer);
  }

  #tick() {
    const now = new Date();
    const end = new Date(now);
    end.setHours(23, 59, 59, 999);
    const left = Math.max(0, Math.floor((end.getTime() - now.getTime()) / 1000));
    const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
    if (this.refs.h) this.refs.h.textContent = pad(Math.floor(left / 3600));
    if (this.refs.m) this.refs.m.textContent = pad(Math.floor((left % 3600) / 60));
    if (this.refs.s) this.refs.s.textContent = pad(left % 60);
  }
}

if (!customElements.get('dih-carousel')) customElements.define('dih-carousel', DihCarousel);
if (!customElements.get('dih-gallery')) customElements.define('dih-gallery', DihGallery);
if (!customElements.get('dih-cart-button')) customElements.define('dih-cart-button', DihCartButton);
if (!customElements.get('dih-countdown')) customElements.define('dih-countdown', DihCountdown);
