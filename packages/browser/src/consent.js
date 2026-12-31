/** The choice of this browser. Not a token, and it says nothing about who the person is. */
const KEPT = 'credencial.cookies';
const WAIT_MS = 5_000;
const DAY_MS = 86_400_000;
/** How the two halves of the package see each other without one depending on the other. */
const LOGIN_HERE = Symbol.for('credencial.login');
const OPTIONAL_HERE = Symbol.for('credencial.optional');

/** Of the library, and not of the notice: they appear only when something fails. */
const FAILED = 'Não foi possível guardar sua escolha, então nada mudou. Tente de novo.';
const CHANGED = 'O aviso mudou. Confira e escolha de novo.';
const DRAFT = 'Minuta, sem validade jurídica';

/**
 * @typedef {object} ConsentOptions
 * @property {string} api The address of the API of Credencial.
 * @property {string} tenant What comes after `/t/` in the address of the panel.
 * @property {(accepted: string[]) => void} [onAccept] After a choice was kept, with all that is accepted now.
 * @property {(withdrawn: string[]) => void | Promise<void>} [onWithdraw] Erase here what these categories created.
 * It is called at once, and again after the page reloads, when none of their scripts is running any more.
 *
 * @typedef {object} ConsentPage What the library needs from the page. Only the tests give another one.
 * @property {Document} document
 * @property {Pick<Storage, 'getItem' | 'setItem'>} storage
 * @property {() => void} reload
 * @property {() => number} now
 * @property {(listener: (key: string | null) => void) => void} onStorage When another tab changes something.
 *
 * @typedef {{ purpose: string, term: string, recipients: string }} Use
 * @typedef {Use & { id: string, name: string }} Category
 * @typedef {'title' | 'intro' | 'optional' | 'policy' | 'accept' | 'reject' | 'choose' | 'choices' | 'always' | 'term' | 'recipients' | 'save' | 'back' | 'controller' | 'contact' | 'rightsTitle' | 'code'} TextName
 * @typedef {Record<TextName, string> & { rights: string[] }} Texts
 * @typedef {object} CookieNotice
 * @property {string} version
 * @property {boolean} draft
 * @property {number} validDays
 * @property {string} company
 * @property {{ name: string, email: string } | null} contact
 * @property {string} policyUrl
 * @property {Use & { name: string }} necessary
 * @property {Category[]} categories
 * @property {Texts} texts
 *
 * @typedef {object} Kept `version` is missing when the last choice could not be kept, so the notice asks again.
 * @property {string} code
 * @property {number} until
 * @property {string} [version]
 * @property {string[]} categories
 * @property {string[]} [erase] Withdrawn just before the page reloaded.
 */

const TEXTS = /** @type {const} */ (['title', 'intro', 'optional', 'policy', 'accept', 'reject', 'choose', 'choices', 'always', 'term', 'recipients', 'save', 'back', 'controller', 'contact', 'rightsTitle', 'code']);

/** @param {unknown} value @returns {value is string} */
const isText = (value) => typeof value === 'string';
/** @param {unknown} value @returns {value is string[]} */
const isTexts = (value) => Array.isArray(value) && value.every(isText);
/** @param {any} use */
const isUse = (use) => [use?.name, use?.purpose, use?.term, use?.recipients].every(isText);
/** Anything else is the same as no notice. @param {any} it @returns {it is CookieNotice} */
const isNotice = (it) =>
  isText(it?.version) && isText(it.company) && it.validDays > 0 && isText(it.policyUrl) && it.policyUrl.startsWith('https://') && URL.canParse(it.policyUrl) &&
  isUse(it.necessary) && Array.isArray(it.categories) && it.categories.length > 0 && it.categories.every((/** @type {any} */ each) => isUse(each) && isText(each.id)) &&
  (it.contact === null || (isText(it.contact?.name) && isText(it.contact.email))) && TEXTS.every((name) => isText(it.texts?.[name])) && isTexts(it.texts.rights);

/** @returns {ConsentPage} */
const thisPage = () => ({
  document,
  storage: {
    // A browser may forbid it. The person is then asked in every page.
    getItem: (name) => attempt(() => localStorage.getItem(name)) ?? null,
    setItem: (name, value) => attempt(() => localStorage.setItem(name, value)),
  },
  reload: () => location.reload(),
  now: Date.now,
  onStorage: (listener) => addEventListener('storage', ({ key }) => listener(key)),
});
/** @template T @param {() => T} what */
function attempt(what) {
  try {
    return what();
  } catch {
    return undefined;
  }
}
/** @param {symbol} name */
const here = (name) => /** @type {Record<symbol, unknown>} */ (/** @type {unknown} */ (globalThis))[name] === true;
/** @param {symbol} name */
const mark = (name) => void (/** @type {Record<symbol, unknown>} */ (/** @type {unknown} */ (globalThis))[name] = true);

/**
 * The cookie notice of the tenant. Nothing optional runs before the person accepts it, nor when anything fails, nor
 * in a page with the login, because a script from outside would reach the tokens.
 */
class Consent {
  #options;
  #page;
  #address;
  /** @type {View} */
  #view;
  /** @type {CookieNotice | undefined} */
  #notice;
  /** In force in this page. @type {string[]} */
  #accepted = [];
  /** @type {Promise<'chosen' | 'asking' | 'unavailable' | 'login'> | undefined} */
  #opening;

  /**
   * @param {ConsentOptions} options
   * @param {ConsentPage} page
   */
  constructor(options, page) {
    const api = URL.canParse(options.api) ? new URL(options.api) : undefined;
    if (!api || !(api.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(api.hostname))) throw new TypeError('api must be a whole address with https');
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(options.tenant ?? '')) throw new TypeError('tenant must be what comes after /t/ in the address of the panel');
    this.#options = { ...options };
    this.#page = page;
    this.#address = `${options.api.replace(/\/+$/, '')}/v1/cookie-notices/${options.tenant}`;
    this.#view = new View(page.document, { choose: (categories) => this.#choose(categories), more: () => this.#showChoices() });
    page.onStorage((key) => {
      if (key === KEPT || key === null) this.#followOtherTab();
    });
  }

  /**
   * Call it when the page opens, after `createLogin` if the page has it. `asking` shows the notice. `login` means
   * that this page has the login, so nothing optional will run in it. Calling it again gives the same answer.
   */
  open() {
    this.#opening ??= this.#open();
    return this.#opening;
  }

  /** @returns {Promise<'chosen' | 'asking' | 'unavailable' | 'login'>} */
  async #open() {
    await this.#ready();
    const kept = this.#kept();
    if (kept?.erase) {
      await this.#tellWithdrawn(kept.erase);
      delete kept.erase;
      this.#keep(kept);
    }
    if (here(LOGIN_HERE)) return 'login';
    const notice = await this.#read();
    if (!notice) return 'unavailable';
    const choice = this.#choiceOf(notice);
    if (!choice) {
      this.#view.ask(notice);
      return 'asking';
    }
    this.#apply(choice.categories);
    return 'chosen';
  }

  /** Whether the person accepted this category, for what is not a script tag. Ask again each time. @param {string} category */
  allows(category) {
    return !here(LOGIN_HERE) && this.#accepted.includes(category);
  }

  /**
   * Shows the choices, to change them at any time. Put it behind a link that is in every page. False when the notice
   * could not be read: tell the person to try later.
   */
  async choose() {
    await this.#ready();
    this.#notice ??= await this.#read();
    if (!this.#notice) return false;
    this.#showChoices();
    return true;
  }

  #showChoices() {
    const notice = /** @type {CookieNotice} */ (this.#notice);
    const choice = this.#choiceOf(notice);
    this.#view.detail(notice, choice?.categories ?? [], choice?.code);
  }

  /** @param {string[]} categories */
  async #choose(categories) {
    const notice = /** @type {CookieNotice} */ (this.#notice);
    const before = this.#kept();
    const withdrawn = (this.#choiceOf(notice)?.categories ?? []).filter((id) => !categories.includes(id));
    const code = before?.code ?? [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const until = this.#page.now() + notice.validDays * DAY_MS;

    if (withdrawn.length > 0) {
      // In force before anything that may fail. What could not be kept is asked again in the next page.
      this.#accepted = [];
      this.#keep({ code, until, categories: [], erase: withdrawn });
      const [answer] = await Promise.all([this.#save(notice, categories, code), this.#tellWithdrawn(withdrawn)]);
      if (answer === 'kept') this.#keep({ code, until, version: notice.version, categories, erase: withdrawn });
      this.#page.reload();
      return;
    }

    const answer = await this.#save(notice, categories, code);
    if (answer === 'kept') {
      this.#keep({ code, until, version: notice.version, categories });
      this.#view.close();
      this.#apply(categories);
      this.#options.onAccept?.([...this.#accepted]);
      return;
    }
    if (answer === 'changed') {
      const newer = await this.#read('reload');
      if (newer) return this.#view.ask(newer, CHANGED);
    }
    // Nothing runs either way, so who refused is not held here. The next page asks again.
    if (categories.length === 0) return this.#view.close();
    this.#view.fail(FAILED);
  }

  /** @param {string[]} categories */
  #apply(categories) {
    if (here(LOGIN_HERE)) return;
    this.#accepted = [...categories];
    if (categories.length === 0) return;
    // The login refuses to start in this page from now on.
    mark(OPTIONAL_HERE);
    for (const waiting of this.#page.document.querySelectorAll('script[type="text/plain"][data-credencial]')) {
      if (!categories.includes(waiting.getAttribute('data-credencial') ?? '')) continue;
      const script = this.#page.document.createElement('script');
      for (const { name, value } of waiting.attributes) if (!['type', 'data-credencial', 'data-src', 'nonce'].includes(name)) script.setAttribute(name, value);
      // The browser hides it from the attribute.
      script.nonce = /** @type {HTMLScriptElement} */ (waiting).nonce;
      // In the order of the page, as if they had always been there.
      script.async = waiting.hasAttribute('async');
      const type = waiting.getAttribute('data-type');
      if (type) script.type = type;
      const source = waiting.getAttribute('data-src');
      if (source) script.src = source;
      else script.textContent = waiting.textContent;
      waiting.replaceWith(script);
    }
  }

  /** Someone withdrew in another tab, and the scripts are still running in this one. */
  #followOtherTab() {
    const kept = this.#kept();
    const withdrawn = this.#accepted.filter((id) => !kept?.categories.includes(id));
    if (withdrawn.length === 0) return;
    this.#accepted = [];
    void this.#tellWithdrawn(withdrawn).then(() => this.#page.reload());
  }

  /** A failure of the application does not keep the scripts running. @param {string[]} withdrawn */
  async #tellWithdrawn(withdrawn) {
    try {
      await Promise.race([this.#options.onWithdraw?.(withdrawn), new Promise((resolve) => setTimeout(resolve, WAIT_MS))]);
    } catch (error) {
      console.error('onWithdraw failed', error);
    }
  }

  /** Whatever is there, maybe of an older version. @returns {Kept | undefined} */
  #kept() {
    const kept = attempt(() => JSON.parse(this.#page.storage.getItem(KEPT) ?? 'null'));
    const valid = kept && /^[0-9a-f]{32}$/.test(kept.code) && kept.until > this.#page.now() && isTexts(kept.categories) && (kept.erase === undefined || isTexts(kept.erase));
    return valid ? kept : undefined;
  }

  /** Only for the notice that the person read. @param {CookieNotice} notice */
  #choiceOf(notice) {
    const kept = this.#kept();
    return kept?.version === notice.version ? kept : undefined;
  }

  /** @param {Kept} kept */
  #keep(kept) {
    this.#page.storage.setItem(KEPT, JSON.stringify(kept));
  }

  /** @param {RequestCache} [cache] */
  async #read(cache = 'default') {
    try {
      const response = await fetch(this.#address, { ...ALONE, cache, signal: AbortSignal.timeout(WAIT_MS) });
      const notice = response.ok ? await response.json() : undefined;
      this.#notice = isNotice(notice) ? notice : undefined;
    } catch {
      this.#notice = undefined;
    }
    return this.#notice;
  }

  /**
   * Sent once. A choice that was lost is made again by the person.
   * @param {CookieNotice} notice
   * @param {string[]} categories
   * @param {string} code
   * @returns {Promise<'kept' | 'changed' | 'lost'>}
   */
  async #save({ version }, categories, code) {
    try {
      const response = await fetch(`${this.#address}/choices`, { ...ALONE, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version, categories, code }), signal: AbortSignal.timeout(WAIT_MS) });
      return response.ok ? 'kept' : response.status === 409 ? 'changed' : 'lost';
    } catch {
      return 'lost';
    }
  }

  /** Before that, the scripts of the page are not all there. */
  async #ready() {
    const { document } = this.#page;
    if (document.readyState === 'loading') await new Promise((resolve) => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
  }
}

/** No cookie, no address of the page, no redirect to somewhere else.
 * @type {RequestInit} */
const ALONE = { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' };

/**
 * A sheet of its own, because the policy of a careful page forbids styles in the text. A browser without `light-dark`
 * would drop the colours and leave the notice transparent, so it gets the light ones. No colour of a brand and no font
 * to download: it has to fit in the page of any tenant. The theme is the one of the person's system, not of the page.
 */
const STYLE = `
:host { all: initial; }
* { box-sizing: border-box; margin: 0; padding: 0; }
dialog { color-scheme: light; --surface: #ffffff; --text: #1f1f1f; --muted: #5c5c5c; --block: #f3f3f3; --line: #d6d6d6; --danger: #b91c1c;
  position: fixed; border: 0 solid var(--line); overflow: auto; overscroll-behavior: contain; overflow-wrap: anywhere;
  font: 400 0.9375rem/1.5 system-ui, 'Segoe UI', Roboto, sans-serif; color: var(--text); background: var(--surface); }
dialog::backdrop { background: rgb(0 0 0 / 58%); }
.notice { inset: auto 0 0; width: 100%; max-width: none; max-height: 100vh; max-height: 100dvh; border-top-width: 1px; border-radius: 12px 12px 0 0; }
.notice .inside { padding-top: 20px; padding-bottom: calc(20px + env(safe-area-inset-bottom)); }
.choices { inset: 0; width: 100%; max-width: none; height: 100vh; height: 100dvh; max-height: none; }
.choices[open] { display: flex; flex-direction: column; }
.inside, .foot { display: grid; gap: 10px; align-content: start; width: 100%; max-width: 960px; margin: 0 auto; padding: 16px; }
.choices .inside { flex: 1 0 auto; padding-top: 20px; }
.foot { position: sticky; bottom: 0; padding-bottom: calc(16px + env(safe-area-inset-bottom)); background: var(--surface); border-top: 1px solid var(--line); }
h2 { font-size: 1.25rem; font-weight: 600; line-height: 1.3; }
h3 { margin-top: 8px; font-size: 0.9375rem; font-weight: 600; }
a { color: var(--text); font-weight: 500; text-underline-offset: 3px; }
ul { padding-left: 1.1rem; display: grid; gap: 6px; font-size: 0.875rem; color: var(--muted); }
.muted { color: var(--muted); }
.draft, dt { font: 400 0.75rem/1.4 'Courier New', Courier, monospace; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); }
.draft { justify-self: start; padding: 4px 8px; border-radius: 4px; background: var(--block); }
.error { color: var(--danger); font-weight: 600; }
.error:empty { display: none; }
.category { padding: 6px 14px 14px; border-radius: 8px; background: var(--block); }
label { display: flex; gap: 10px; align-items: center; min-height: 44px; font-weight: 600; cursor: pointer; }
label:has(:disabled) { cursor: default; }
input { appearance: none; display: grid; place-items: center; width: 22px; height: 22px; flex: none; border: 1px solid var(--text); border-radius: 5px; background: var(--surface); cursor: inherit; }
input:checked { background: var(--text); }
input:checked::before { content: ''; width: 12px; height: 7px; border: solid var(--surface); border-width: 0 0 2px 2px; transform: translateY(-2px) rotate(-45deg); }
input:disabled { opacity: 0.5; }
dl { display: grid; gap: 4px; margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--line); }
dl div { display: flex; flex-wrap: wrap; gap: 0 16px; align-items: baseline; justify-content: space-between; }
dd { font-size: 0.875rem; }
code { font: 0.875rem/1.5 'Courier New', Courier, monospace; user-select: all; }
.actions { display: grid; gap: 8px; }
.notice .actions { margin-top: 6px; }
button { min-height: 44px; padding: 8px 16px; font: inherit; font-weight: 600; cursor: pointer; border-radius: 6px; border: 1px solid var(--text); color: var(--surface); background: var(--text); }
button.quiet { color: var(--text); background: transparent; }
button.back { position: sticky; top: 8px; z-index: 1; flex: none; align-self: flex-end; width: 44px; margin: 8px 8px -52px 0; padding: 0; border-color: transparent; color: var(--text); background: var(--surface); font-size: 1.5rem; font-weight: 400; line-height: 1; }
.choices h2 { padding-right: 40px; }
[aria-busy='true'] button { opacity: 0.6; cursor: progress; }
:focus-visible { outline: 2px solid var(--text); outline-offset: 2px; }
h2:focus-visible { outline: none; }
@supports (color: light-dark(#000, #fff)) {
  dialog { color-scheme: light dark; --surface: light-dark(#ffffff, #1b1b1b); --text: light-dark(#1f1f1f, #f2f2f2); --muted: light-dark(#5c5c5c, #b8b8b8); --block: light-dark(#f3f3f3, #262626); --line: light-dark(#d6d6d6, #3d3d3d); --danger: light-dark(#b91c1c, #ffb4ab); }
  dialog::backdrop { background: light-dark(rgb(0 0 0 / 58%), rgb(0 0 0 / 73%)); }
}
@media (min-width: 48rem) {
  .notice { border-radius: 0; }
  .notice .inside { padding-top: 28px; padding-bottom: 32px; }
  .notice .actions { grid-template-columns: repeat(3, 1fr); gap: 12px; }
  .choices { width: 640px; height: fit-content; max-height: calc(100vh - 64px); max-height: calc(100dvh - 64px); margin: auto; border-width: 1px; border-radius: 12px; }
  .choices .inside, .foot { padding-left: 32px; padding-right: 32px; }
  .choices .inside { padding-top: 28px; }
  button.back { top: 12px; margin: 12px 12px -56px 0; }
  .foot { padding-bottom: 24px; }
  .foot .actions { grid-template-columns: 1fr 1fr; gap: 10px; }
  .foot button:first-child { grid-column: 1 / -1; }
}
@media (prefers-reduced-motion: no-preference) {
  .notice.arriving { animation: rise 250ms cubic-bezier(0.2, 0, 0, 1); }
  .choices { animation: fade 150ms ease-out; }
  .arriving::backdrop { animation: fade 250ms ease-out; }
}
@keyframes rise { from { transform: translateY(100%); } }
@keyframes fade { from { opacity: 0; } }
@media (max-height: 30rem) { .foot { position: static; } }
@media (forced-colors: active) { button { border-color: ButtonText; } input { appearance: auto; } input:checked::before { content: none; } }
`;

/** Everything goes in as text, never as HTML. It lives in a shadow tree, so the styles of the page do not reach it. */
class View {
  #document;
  #on;
  /** @type {HTMLElement | undefined} */
  #host;
  /** @type {ShadowRoot | undefined} */
  #root;
  #busy = false;
  /** @type {HTMLDialogElement | undefined} The one on the screen. */
  #dialog;
  /** @type {CSSStyleSheet | undefined} Keeps the page behind from scrolling. */
  #lock;
  /** @type {HTMLElement | null} Where the person was in the page, before the first screen. */
  #from = null;
  /** @type {CookieNotice | undefined} Still without an answer. */
  #asking;

  /**
   * @param {Document} document
   * @param {{ choose: (categories: string[]) => Promise<void>, more: () => void }} on
   */
  constructor(document, on) {
    this.#document = document;
    this.#on = on;
  }

  /**
   * The first screen. The page waits behind it, and only an answer closes it.
   * @param {CookieNotice} notice
   * @param {string} [message]
   */
  ask(notice, message = '') {
    this.#asking = notice;
    const { texts, categories } = notice;
    this.#show(
      this.#element('dialog', { class: 'notice', 'aria-labelledby': 'title' }, [
        this.#element('div', { class: 'inside' }, [
          ...this.#draft(notice),
          this.#title('title', texts.title),
          this.#element('p', {}, [texts.intro]),
          this.#element('p', { class: 'muted' }, [`${texts.optional}: ${categories.map(({ name }) => name).join(', ')}. `, this.#policy(notice)]),
          this.#element('p', { class: 'error', role: 'alert' }, [message]),
          this.#element('div', { class: 'actions' }, [...this.#allOrNothing(notice), this.#button(texts.choose, () => this.#on.more(), { class: 'quiet' })]),
        ]),
      ]),
      () => {},
    );
  }

  /**
   * @param {CookieNotice} notice
   * @param {string[]} accepted
   * @param {string | undefined} code
   */
  detail(notice, accepted, code) {
    const { texts, contact } = notice;
    const boxes = notice.categories.map(({ id }) => {
      const box = /** @type {HTMLInputElement} */ (this.#element('input', { type: 'checkbox', name: id }));
      box.checked = accepted.includes(id);
      return box;
    });
    const always = /** @type {HTMLInputElement} */ (this.#element('input', { type: 'checkbox', disabled: '' }));
    always.checked = true;
    /** @param {HTMLInputElement} box @param {Use & { name: string }} use @param {string} [note] */
    const category = (box, { name, purpose, term, recipients }, note) =>
      this.#element('div', { class: 'category' }, [
        this.#element('label', {}, [box, note ? `${name} (${note.toLowerCase()})` : name]),
        this.#element('p', {}, [purpose]),
        this.#element('dl', {}, [
          this.#element('div', {}, [this.#element('dt', {}, [texts.term]), this.#element('dd', {}, [term])]),
          this.#element('div', {}, [this.#element('dt', {}, [texts.recipients]), this.#element('dd', {}, [recipients])]),
        ]),
      ]);
    this.#show(
      this.#element('dialog', { class: 'choices', 'aria-labelledby': 'choices' }, [
        this.#button('×', () => this.#leaveDetail(), { class: 'back', 'aria-label': texts.back }),
        this.#element('div', { class: 'inside' }, [
          ...this.#draft(notice),
          this.#title('choices', texts.choices),
          this.#element('div', { class: 'muted' }, [
            this.#element('p', {}, [`${texts.controller}: ${notice.company}. `, this.#policy(notice)]),
            ...(contact ? [this.#element('p', {}, [`${texts.contact}: ${contact.name}, `, this.#element('a', { href: `mailto:${contact.email}` }, [contact.email])])] : []),
          ]),
          category(always, notice.necessary, texts.always),
          ...notice.categories.map((each, index) => category(/** @type {HTMLInputElement} */ (boxes[index]), each)),
          this.#element('h3', {}, [texts.rightsTitle]),
          this.#element('ul', {}, texts.rights.map((text) => this.#element('li', {}, [text]))),
          ...(code ? [this.#element('p', { class: 'muted' }, [`${texts.code}: `, this.#element('code', {}, [code])])] : []),
        ]),
        this.#element('div', { class: 'foot' }, [
          this.#element('p', { class: 'error', role: 'alert' }),
          this.#element('div', { class: 'actions' }, [
            this.#button(texts.save, () => this.#send(boxes.filter(({ checked }) => checked).map(({ name }) => name))),
            ...this.#allOrNothing(notice, { class: 'quiet' }),
          ]),
        ]),
      ]),
      () => this.#leaveDetail(),
    );
  }

  close() {
    this.#asking = undefined;
    this.#closeDialog();
    this.#document.adoptedStyleSheets = this.#document.adoptedStyleSheets.filter((sheet) => sheet !== this.#lock);
    this.#lock = undefined;
    this.#host?.remove();
    this.#host = undefined;
    // The browser only gives the focus back when it was still inside, and a click on the text or behind takes it away.
    if (this.#focused() === this.#document.body) this.#from?.focus({ preventScroll: true });
    this.#from = null;
  }

  #focused() {
    let focused = this.#document.activeElement ?? this.#document.body;
    while (focused.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
    return /** @type {HTMLElement} */ (focused);
  }

  /** @param {string} message */
  fail(message) {
    const place = this.#root?.querySelector('.error');
    if (place) place.textContent = message;
  }

  /** Leaving the choices is not an answer either. */
  #leaveDetail() {
    if (this.#busy) return;
    const notice = this.#asking;
    if (!notice) return this.close();
    this.ask(notice);
    /** @type {HTMLElement | null | undefined} */ (this.#root?.querySelector('.actions button:last-child'))?.focus();
  }

  /** @param {string[]} categories */
  async #send(categories) {
    // One answer at a time, and the focus stays where it is.
    if (this.#busy) return;
    this.#busy = true;
    const shown = this.#root?.lastElementChild;
    shown?.setAttribute('aria-busy', 'true');
    this.fail('');
    try {
      await this.#on.choose(categories);
    } finally {
      this.#busy = false;
      shown?.removeAttribute('aria-busy');
    }
  }

  /** The two have the same weight. @param {CookieNotice} notice @param {Record<string, string>} [attributes] */
  #allOrNothing({ texts, categories }, attributes) {
    return [this.#button(texts.accept, () => this.#send(categories.map(({ id }) => id)), attributes), this.#button(texts.reject, () => this.#send([]), attributes)];
  }

  /** @param {CookieNotice} notice */
  #draft({ draft }) {
    return draft ? [this.#element('p', { class: 'draft' }, [DRAFT])] : [];
  }

  /** The focus starts here, so that no key answers by accident. @param {string} id @param {string} text */
  #title(id, text) {
    return this.#element('h2', { id, tabindex: '-1', autofocus: '' }, [text]);
  }

  /** @param {CookieNotice} notice */
  #policy({ policyUrl, texts }) {
    return this.#element('a', { href: policyUrl, rel: 'noreferrer' }, [texts.policy]);
  }

  /** @param {string} text @param {() => unknown} act @param {Record<string, string>} [attributes] */
  #button(text, act, attributes = {}) {
    const button = this.#element('button', { type: 'button', ...attributes }, [text]);
    button.addEventListener('click', () => void act());
    return button;
  }

  /** @param {string} name @param {Record<string, string>} [attributes] @param {(Node | string)[]} [children] */
  #element(name, attributes = {}, children = []) {
    const element = this.#document.createElement(name);
    for (const [attribute, value] of Object.entries(attributes)) element.setAttribute(attribute, value);
    element.append(...children);
    return element;
  }

  /**
   * @param {HTMLElement} content
   * @param {() => void} leave When the person asks to close it by the keyboard or by a gesture.
   */
  #show(content, leave) {
    const dialog = /** @type {HTMLDialogElement} */ (content);
    const Sheet = /** @type {Window & typeof globalThis} */ (this.#document.defaultView).CSSStyleSheet;
    if (!this.#host) {
      // Only here: from one screen to the other, the page behind stays dark.
      dialog.classList.add('arriving');
      this.#from = this.#focused();
      this.#host = this.#element('div', { lang: 'pt-BR' });
      this.#root = this.#host.attachShadow({ mode: 'open' });
      const sheet = new Sheet();
      sheet.replaceSync(STYLE);
      this.#root.adoptedStyleSheets = [sheet];
      this.#document.body.prepend(this.#host);
    }
    if (!this.#lock) {
      const { innerWidth } = /** @type {Window} */ (this.#document.defaultView);
      // Without its scrollbar, the page would move to the side.
      const gutter = innerWidth > this.#document.documentElement.clientWidth ? ' scrollbar-gutter: stable !important;' : '';
      this.#lock = new Sheet();
      this.#lock.replaceSync(`html { overflow: hidden !important;${gutter} }`);
      this.#document.adoptedStyleSheets = [...this.#document.adoptedStyleSheets, this.#lock];
    }
    this.#closeDialog();
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      leave();
    });
    // The browser may close it without asking, as when Esc is pressed twice.
    dialog.addEventListener('close', () => {
      if (this.#dialog !== dialog) return;
      leave();
      if (this.#dialog !== dialog) return;
      dialog.classList.remove('arriving');
      dialog.showModal();
    });
    this.#root?.replaceChildren(dialog);
    this.#dialog = dialog;
    dialog.showModal();
  }

  /** The browser gives the focus back, when it is inside. */
  #closeDialog() {
    const dialog = this.#dialog;
    this.#dialog = undefined;
    dialog?.close();
  }
}

/**
 * One for each page.
 * @param {ConsentOptions} options
 * @param {ConsentPage} [page]
 */
export function createConsent(options, page = thisPage()) {
  return new Consent(options, page);
}
