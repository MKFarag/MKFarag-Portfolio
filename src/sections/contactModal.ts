import { CONFIG } from '../config';
import { CONTENT } from '../content';
import { sendMessage } from '../utils/contactApi';
import { prefersReducedMotion } from '../utils/reducedMotion';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// 11x9 pixel-art checkmark coordinates ordered sequentially along the stroke for pixel-by-pixel reveal.
const CHECKMARK_PIXELS: ReadonlyArray<readonly [number, number]> = [
  [0, 4],
  [1, 4],
  [1, 5],
  [2, 5],
  [2, 6],
  [3, 6],
  [3, 7],
  [4, 7],
  [4, 8],
  [5, 7],
  [5, 6],
  [6, 6],
  [6, 5],
  [7, 5],
  [7, 4],
  [8, 4],
  [8, 3],
  [9, 3],
  [9, 2],
  [10, 2],
  [10, 1],
];

type ModalState = 'idle' | 'sending' | 'success' | 'error';

export interface ContactBurstEvent {
  readonly x: number;
  readonly y: number;
  readonly count: number;
}

let overlayEl: HTMLDivElement | null = null;
let dialogEl: HTMLDivElement | null = null;
let bodyEl: HTMLDivElement | null = null;
let closeIconBtn: HTMLButtonElement | null = null;

let formEl: HTMLFormElement | null = null;
let nameInput: HTMLInputElement | null = null;
let emailInput: HTMLInputElement | null = null;
let needButtons: HTMLButtonElement[] = [];
let selectedNeed = '';
let messageInput: HTMLTextAreaElement | null = null;
let charCountEl: HTMLSpanElement | null = null;
let honeypotInput: HTMLInputElement | null = null;
let statusEl: HTMLDivElement | null = null;
let submitBtn: HTMLButtonElement | null = null;

let isOpen = false;
let state: ModalState = 'idle';
let lastTriggerEl: HTMLElement | null = null;
// In-memory only cooldown (no localStorage) blocking repeat submissions for 60s after success.
let lastSuccessAtMs = 0;

let openChangeHandler: ((open: boolean) => void) | null = null;
let pixelBurstHandler: ((event: ContactBurstEvent) => void) | null = null;

let handleDocumentKeyDown: ((event: KeyboardEvent) => void) | null = null;

function getFocusableElements(): HTMLElement[] {
  if (!dialogEl) return [];
  const all = Array.from(dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return all.filter((el) => {
    if (el.getAttribute('aria-hidden') === 'true') return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
}

function updateCharCounter(): void {
  if (!charCountEl || !messageInput) return;
  const currentLen = messageInput.value.length;
  charCountEl.textContent = `${currentLen} / ${CONFIG.contactForm.messageMaxLength}`;
}

function truncateWithEllipsis(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  return `${value.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function setStatusMessage(
  headingText: string | null,
  bodyText: string,
  variant: 'info' | 'error',
  includeEmailFallback: boolean,
): void {
  if (!statusEl) return;
  statusEl.replaceChildren();
  statusEl.className = `contact-modal__status contact-modal__status--${variant}`;

  if (!headingText && bodyText.length === 0) {
    statusEl.hidden = true;
    return;
  }

  statusEl.hidden = false;

  if (headingText) {
    const heading = document.createElement('p');
    heading.className = 'contact-modal__status-heading';
    heading.textContent = headingText;
    statusEl.appendChild(heading);
  }

  const body = document.createElement('p');
  body.className = 'contact-modal__status-body';
  body.appendChild(document.createTextNode(bodyText));

  if (includeEmailFallback) {
    body.appendChild(document.createTextNode(' '));
    const mailLink = document.createElement('a');
    mailLink.className = 'contact-modal__fallback-link';
    mailLink.href = `mailto:${CONTENT.identity.email}`;
    mailLink.textContent = CONTENT.identity.email;
    body.appendChild(mailLink);
    body.appendChild(document.createTextNode('.'));
  }

  statusEl.appendChild(body);
}

function setSelectedNeed(value: string): void {
  selectedNeed = value;
  for (const btn of needButtons) {
    const isSelected = btn.dataset.value === value;
    btn.setAttribute('aria-checked', isSelected ? 'true' : 'false');
    btn.classList.toggle('contact-chip--selected', isSelected);
  }
}

function setFormDisabled(disabled: boolean): void {
  if (!formEl) return;
  formEl.setAttribute('aria-busy', disabled ? 'true' : 'false');
  if (nameInput) nameInput.disabled = disabled;
  if (emailInput) emailInput.disabled = disabled;
  if (messageInput) messageInput.disabled = disabled;
  for (const btn of needButtons) {
    btn.disabled = disabled;
  }
  if (submitBtn) {
    submitBtn.disabled = disabled;
    submitBtn.textContent = disabled
      ? CONTENT.contactForm.sendingLabel
      : CONTENT.contactForm.submitLabel;
  }
}

function createPixelCheckmark(reduced: boolean): HTMLDivElement {
  const grid = document.createElement('div');
  grid.className = reduced
    ? 'contact-checkmark contact-checkmark--instant'
    : 'contact-checkmark';
  grid.setAttribute('aria-hidden', 'true');

  // 3px squares with 1px gap (4px pitch) across 11x9 cells; pixels appear sequentially over ~400ms.
  const pitch = 4;
  const totalPixels = CHECKMARK_PIXELS.length;
  const pixelFadeMs = 80;
  const staggerSpanMs = Math.max(0, CONFIG.contactForm.checkmarkDrawDurationMs - pixelFadeMs);

  CHECKMARK_PIXELS.forEach(([col, row], idx) => {
    const px = document.createElement('span');
    px.className = 'contact-checkmark__px';
    px.style.left = `${col * pitch}px`;
    px.style.top = `${row * pitch}px`;
    if (!reduced) {
      const delayMs = totalPixels > 1 ? (idx / (totalPixels - 1)) * staggerSpanMs : 0;
      px.style.animationDelay = `${Math.round(delayMs)}ms`;
    }
    grid.appendChild(px);
  });

  return grid;
}

function renderSuccessView(visitorName: string, visitorEmail: string): void {
  if (!bodyEl) return;
  state = 'success';

  const copy = CONTENT.contactForm;
  const cf = CONFIG.contactForm;
  const reduced = prefersReducedMotion();

  const displayName = truncateWithEllipsis(
    visitorName.trim() || copy.successFallbackName,
    cf.successNameDisplayMax,
  );
  const displayEmail = truncateWithEllipsis(
    visitorEmail.trim() || CONTENT.identity.email,
    cf.successEmailDisplayMax,
  );

  const wrap = document.createElement('div');
  wrap.className = 'contact-modal__success';
  wrap.setAttribute('aria-live', 'polite');

  const checkmark = createPixelCheckmark(reduced);

  const heading = document.createElement('h3');
  heading.className = 'contact-modal__success-heading';
  heading.tabIndex = -1;
  heading.textContent = copy.successHeading;

  const body = document.createElement('p');
  body.className = 'contact-modal__success-body';
  body.appendChild(document.createTextNode(copy.successBodyBeforeName));

  const nameSpan = document.createElement('span');
  nameSpan.className = 'contact-modal__success-em';
  nameSpan.textContent = displayName;
  body.appendChild(nameSpan);

  body.appendChild(document.createTextNode(copy.successBodyBetween));

  const emailSpan = document.createElement('span');
  emailSpan.className = 'contact-modal__success-em';
  emailSpan.textContent = displayEmail;
  body.appendChild(emailSpan);

  body.appendChild(document.createTextNode(copy.successBodyAfterEmail));

  const statusLine = document.createElement('p');
  statusLine.className = 'contact-modal__success-status';

  const statusDot = document.createElement('span');
  statusDot.className = 'contact-modal__success-dot';
  statusDot.setAttribute('aria-hidden', 'true');
  statusDot.textContent = '■';

  statusLine.append(statusDot, document.createTextNode(` ${copy.successStatusLabel}`));

  const footerActions = document.createElement('div');
  footerActions.className = 'contact-modal__success-actions';

  const doneBtn = document.createElement('button');
  doneBtn.type = 'button';
  doneBtn.className = 'btn btn--outlined contact-modal__done-btn';
  doneBtn.textContent = copy.closeButtonLabel;
  doneBtn.addEventListener('click', () => {
    close();
  });

  const cvLink = document.createElement('a');
  cvLink.className = 'contact-modal__cv-link';
  cvLink.href = CONTENT.identity.cvSrc;
  cvLink.download = CONTENT.identity.cvDownloadName;
  cvLink.textContent = copy.successCvLinkLabel;

  footerActions.append(doneBtn, cvLink);
  wrap.append(checkmark, heading, body, statusLine, footerActions);
  bodyEl.replaceChildren(wrap);

  if (!reduced && dialogEl) {
    const rect = dialogEl.getBoundingClientRect();
    pixelBurstHandler?.({
      x: rect.left + rect.width * 0.5,
      y: rect.top + rect.height * 0.5,
      count: cf.successBurstCount,
    });
  }

  // Move focus directly to the success heading so screen readers announce delivery cleanly.
  queueMicrotask(() => {
    heading.focus({ preventScroll: true });
  });
}

function keepFocusedFieldVisible(el: HTMLElement): void {
  // Keep focused form controls centered inside the scrollable dialog when a mobile keyboard opens.
  if (window.innerWidth >= CONFIG.breakpoints.mobile && window.innerHeight > 540) return;
  const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
  el.scrollIntoView({ block: 'center', behavior });
  window.setTimeout(() => {
    if (document.activeElement === el && isOpen) {
      el.scrollIntoView({ block: 'center', behavior });
    }
  }, 180);
}

function resetAndMountForm(): void {
  if (!bodyEl) return;
  state = 'idle';
  selectedNeed = '';
  needButtons = [];

  const copy = CONTENT.contactForm;
  const cf = CONFIG.contactForm;

  formEl = document.createElement('form');
  formEl.className = 'contact-modal__form';
  formEl.noValidate = true;

  // Name field
  const nameGroup = document.createElement('div');
  nameGroup.className = 'contact-field';

  const nameLabel = document.createElement('label');
  nameLabel.className = 'contact-field__label';
  nameLabel.htmlFor = 'contact-name';
  nameLabel.textContent = copy.fields.name.label;

  nameInput = document.createElement('input');
  nameInput.id = 'contact-name';
  nameInput.name = 'name';
  nameInput.type = 'text';
  nameInput.className = 'contact-field__input';
  nameInput.required = true;
  nameInput.maxLength = cf.nameMaxLength;
  nameInput.autocomplete = 'name';
  nameInput.placeholder = copy.fields.name.placeholder;
  nameInput.addEventListener('focus', () => {
    if (nameInput) keepFocusedFieldVisible(nameInput);
  });

  nameGroup.append(nameLabel, nameInput);

  // Email field
  const emailGroup = document.createElement('div');
  emailGroup.className = 'contact-field';

  const emailLabel = document.createElement('label');
  emailLabel.className = 'contact-field__label';
  emailLabel.htmlFor = 'contact-email';
  emailLabel.textContent = copy.fields.email.label;

  emailInput = document.createElement('input');
  emailInput.id = 'contact-email';
  emailInput.name = 'email';
  emailInput.type = 'email';
  emailInput.className = 'contact-field__input';
  emailInput.required = true;
  emailInput.maxLength = cf.emailMaxLength;
  emailInput.autocomplete = 'email';
  emailInput.placeholder = copy.fields.email.placeholder;
  emailInput.addEventListener('focus', () => {
    if (emailInput) keepFocusedFieldVisible(emailInput);
  });

  emailGroup.append(emailLabel, emailInput);

  // "What do you need?" selectable chips
  const needGroup = document.createElement('div');
  needGroup.className = 'contact-field';

  const needLabel = document.createElement('span');
  needLabel.id = 'contact-need-label';
  needLabel.className = 'contact-field__label';
  needLabel.textContent = copy.fields.need.label;

  const chipRow = document.createElement('div');
  chipRow.className = 'contact-chips';
  chipRow.setAttribute('role', 'radiogroup');
  chipRow.setAttribute('aria-labelledby', 'contact-need-label');
  chipRow.setAttribute('aria-required', 'true');

  copy.fields.need.options.forEach((option, idx) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'contact-chip';
    chip.setAttribute('role', 'radio');
    chip.setAttribute('aria-checked', 'false');
    chip.dataset.value = option;
    chip.textContent = option;

    chip.addEventListener('click', () => {
      setSelectedNeed(option);
      if (state === 'error') {
        setStatusMessage(null, '', 'info', false);
        state = 'idle';
      }
    });

    chip.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault();
        const next = needButtons[(idx + 1) % needButtons.length];
        if (next) {
          setSelectedNeed(next.dataset.value ?? '');
          next.focus();
        }
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault();
        const prev = needButtons[(idx - 1 + needButtons.length) % needButtons.length];
        if (prev) {
          setSelectedNeed(prev.dataset.value ?? '');
          prev.focus();
        }
      }
    });

    needButtons.push(chip);
    chipRow.appendChild(chip);
  });

  needGroup.append(needLabel, chipRow);

  // Message field + live character counter
  const msgGroup = document.createElement('div');
  msgGroup.className = 'contact-field';

  const msgHead = document.createElement('div');
  msgHead.className = 'contact-field__head';

  const msgLabel = document.createElement('label');
  msgLabel.className = 'contact-field__label';
  msgLabel.htmlFor = 'contact-message';
  msgLabel.textContent = copy.fields.message.label;

  charCountEl = document.createElement('span');
  charCountEl.className = 'contact-field__counter';
  charCountEl.setAttribute('aria-live', 'off');

  msgHead.append(msgLabel, charCountEl);

  messageInput = document.createElement('textarea');
  messageInput.id = 'contact-message';
  messageInput.name = 'message';
  messageInput.className = 'contact-field__textarea';
  messageInput.required = true;
  messageInput.minLength = cf.messageMinLength;
  messageInput.maxLength = cf.messageMaxLength;
  messageInput.rows = 4;
  messageInput.placeholder = copy.fields.message.placeholder;
  messageInput.addEventListener('input', updateCharCounter);
  messageInput.addEventListener('focus', () => {
    if (messageInput) keepFocusedFieldVisible(messageInput);
  });

  msgGroup.append(msgHead, messageInput);

  // Hidden off-screen honeypot field (never visible to real visitors or screen readers).
  honeypotInput = document.createElement('input');
  honeypotInput.type = 'text';
  honeypotInput.name = copy.honeypotFieldName;
  honeypotInput.className = 'contact-modal__hp';
  honeypotInput.tabIndex = -1;
  honeypotInput.setAttribute('aria-hidden', 'true');
  honeypotInput.autocomplete = 'off';

  // Status banner (aria-live="polite" for validation, cooldown, and send errors).
  statusEl = document.createElement('div');
  statusEl.className = 'contact-modal__status';
  statusEl.setAttribute('aria-live', 'polite');
  statusEl.hidden = true;

  // Primary submit button (green accent).
  const actions = document.createElement('div');
  actions.className = 'contact-modal__actions';

  submitBtn = document.createElement('button');
  submitBtn.type = 'submit';
  submitBtn.className = 'btn btn--primary contact-modal__submit';
  submitBtn.textContent = copy.submitLabel;

  actions.appendChild(submitBtn);

  formEl.append(nameGroup, emailGroup, needGroup, msgGroup, honeypotInput, statusEl, actions);
  formEl.addEventListener('submit', (event: SubmitEvent) => {
    event.preventDefault();
    void handleSubmit();
  });

  bodyEl.replaceChildren(formEl);
  updateCharCounter();
}

async function handleSubmit(): Promise<void> {
  if (state === 'sending' || !nameInput || !emailInput || !messageInput) return;

  const copy = CONTENT.contactForm;
  const cf = CONFIG.contactForm;

  const trimmedName = nameInput.value.trim().slice(0, cf.nameMaxLength);
  const trimmedEmail = emailInput.value.trim().slice(0, cf.emailMaxLength);
  const trimmedMessage = messageInput.value.trim().slice(0, cf.messageMaxLength);

  // Honeypot trap: if filled, pretend success and send nothing over the network.
  if (honeypotInput && honeypotInput.value.trim().length > 0) {
    renderSuccessView(trimmedName, trimmedEmail);
    return;
  }

  // Client-side in-memory cooldown (60s after a successful submission).
  const elapsedSec = (Date.now() - lastSuccessAtMs) / 1000;
  if (lastSuccessAtMs > 0 && elapsedSec < cf.cooldownSec) {
    const remainingSec = Math.max(1, Math.ceil(cf.cooldownSec - elapsedSec));
    state = 'error';
    setStatusMessage(
      null,
      `${copy.cooldownPrefix} ${remainingSec}${copy.cooldownSuffix}`,
      'error',
      false,
    );
    return;
  }

  if (trimmedName.length === 0) {
    state = 'error';
    setStatusMessage(null, copy.fields.name.requiredError, 'error', false);
    nameInput.focus({ preventScroll: true });
    return;
  }

  if (trimmedEmail.length === 0) {
    state = 'error';
    setStatusMessage(null, copy.fields.email.requiredError, 'error', false);
    emailInput.focus({ preventScroll: true });
    return;
  }

  if (!EMAIL_RE.test(trimmedEmail)) {
    state = 'error';
    setStatusMessage(null, copy.fields.email.invalidError, 'error', false);
    emailInput.focus({ preventScroll: true });
    return;
  }

  if (selectedNeed.length === 0) {
    state = 'error';
    setStatusMessage(null, copy.fields.need.requiredError, 'error', false);
    needButtons[0]?.focus({ preventScroll: true });
    return;
  }

  if (trimmedMessage.length < cf.messageMinLength) {
    state = 'error';
    setStatusMessage(null, copy.fields.message.requiredError, 'error', false);
    messageInput.focus({ preventScroll: true });
    return;
  }

  state = 'sending';
  setStatusMessage(null, '', 'info', false);
  setFormDisabled(true);

  try {
    await sendMessage({
      name: trimmedName,
      email: trimmedEmail,
      need: selectedNeed,
      message: trimmedMessage,
    });
    lastSuccessAtMs = Date.now();
    renderSuccessView(trimmedName, trimmedEmail);
  } catch {
    // Keep all user-entered form content intact so nothing is lost on error.
    state = 'error';
    setFormDisabled(false);
    setStatusMessage(copy.errorHeading, copy.errorBodyPrefix, 'error', true);
    submitBtn?.focus({ preventScroll: true });
  }
}

function applyOriginFromTrigger(trigger: HTMLElement | null): void {
  if (!dialogEl) return;
  if (!trigger || prefersReducedMotion()) {
    dialogEl.style.transformOrigin = '50% 50%';
    return;
  }

  const triggerRect = trigger.getBoundingClientRect();
  const dialogRect = dialogEl.getBoundingClientRect();
  if (dialogRect.width <= 0 || dialogRect.height <= 0) {
    dialogEl.style.transformOrigin = '50% 50%';
    return;
  }

  const originX = triggerRect.left + triggerRect.width * 0.5 - dialogRect.left;
  const originY = triggerRect.top + triggerRect.height * 0.5 - dialogRect.top;
  dialogEl.style.transformOrigin = `${originX.toFixed(0)}px ${originY.toFixed(0)}px`;
}

export function open(trigger?: HTMLElement): void {
  if (!overlayEl || !dialogEl || isOpen) return;

  isOpen = true;
  lastTriggerEl = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);

  if (state === 'success' || !formEl) {
    resetAndMountForm();
  }

  const reduced = prefersReducedMotion();
  overlayEl.classList.toggle('contact-modal--reduced', reduced);
  overlayEl.hidden = false;
  overlayEl.setAttribute('aria-hidden', 'false');
  openChangeHandler?.(true);

  applyOriginFromTrigger(lastTriggerEl);

  if (reduced) {
    overlayEl.classList.add('contact-modal--open');
  } else {
    // Force initial pre-transition layout frame so scale + fade originates cleanly from button.
    void overlayEl.offsetWidth;
    overlayEl.classList.add('contact-modal--open');

    if (lastTriggerEl) {
      const rect = lastTriggerEl.getBoundingClientRect();
      pixelBurstHandler?.({
        x: rect.left + rect.width * 0.5,
        y: rect.top + rect.height * 0.5,
        count: CONFIG.contactForm.openBurstCount,
      });
    }
  }

  queueMicrotask(() => {
    nameInput?.focus({ preventScroll: true });
  });
}

export function close(): void {
  if (!overlayEl || !isOpen) return;

  isOpen = false;
  overlayEl.classList.remove('contact-modal--open');
  overlayEl.hidden = true;
  overlayEl.setAttribute('aria-hidden', 'true');
  openChangeHandler?.(false);

  if (lastTriggerEl && document.contains(lastTriggerEl)) {
    lastTriggerEl.focus({ preventScroll: true });
  }
  lastTriggerEl = null;
}

export function onOpenChange(handler: (open: boolean) => void): void {
  openChangeHandler = handler;
}

export function onPixelBurst(handler: (event: ContactBurstEvent) => void): void {
  pixelBurstHandler = handler;
}

export function init(): void {
  const copy = CONTENT.contactForm;

  overlayEl = document.createElement('div');
  overlayEl.id = 'contact-modal';
  overlayEl.className = 'contact-modal';
  overlayEl.hidden = true;
  overlayEl.setAttribute('aria-hidden', 'true');

  // Backdrop click closes the modal cleanly.
  overlayEl.addEventListener('click', (event: MouseEvent) => {
    if (event.target === overlayEl) {
      close();
    }
  });

  dialogEl = document.createElement('div');
  dialogEl.className = 'contact-modal__panel';
  dialogEl.setAttribute('role', 'dialog');
  dialogEl.setAttribute('aria-modal', 'true');
  dialogEl.setAttribute('aria-labelledby', 'contact-modal-title');

  const header = document.createElement('div');
  header.className = 'contact-modal__header';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'contact-modal__title-wrap';

  const title = document.createElement('h2');
  title.id = 'contact-modal-title';
  title.className = 'contact-modal__title';
  title.textContent = copy.title;

  const subtitle = document.createElement('p');
  subtitle.className = 'contact-modal__subtitle';
  subtitle.textContent = copy.subtitle;

  titleWrap.append(title, subtitle);

  closeIconBtn = document.createElement('button');
  closeIconBtn.type = 'button';
  closeIconBtn.className = 'contact-modal__close';
  closeIconBtn.setAttribute('aria-label', copy.closeAriaLabel);
  closeIconBtn.textContent = '×';
  closeIconBtn.addEventListener('click', () => {
    close();
  });

  header.append(titleWrap, closeIconBtn);

  bodyEl = document.createElement('div');
  bodyEl.className = 'contact-modal__body';

  dialogEl.append(header, bodyEl);
  overlayEl.appendChild(dialogEl);
  document.body.appendChild(overlayEl);

  resetAndMountForm();

  handleDocumentKeyDown = (event: KeyboardEvent): void => {
    if (!isOpen) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }

    if (event.key !== 'Tab') return;

    const focusables = getFocusableElements();
    if (focusables.length === 0) return;

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;

    if (event.shiftKey) {
      if (active === first || !dialogEl?.contains(active)) {
        event.preventDefault();
        last?.focus();
      }
    } else if (active === last || !dialogEl?.contains(active)) {
      event.preventDefault();
      first?.focus();
    }
  };
  document.addEventListener('keydown', handleDocumentKeyDown);
}

export function destroy(): void {
  if (isOpen) {
    close();
  }

  if (handleDocumentKeyDown) {
    document.removeEventListener('keydown', handleDocumentKeyDown);
    handleDocumentKeyDown = null;
  }

  overlayEl?.remove();
  overlayEl = null;
  dialogEl = null;
  bodyEl = null;
  closeIconBtn = null;
  formEl = null;
  nameInput = null;
  emailInput = null;
  needButtons = [];
  messageInput = null;
  charCountEl = null;
  honeypotInput = null;
  statusEl = null;
  submitBtn = null;
  openChangeHandler = null;
  pixelBurstHandler = null;
  lastTriggerEl = null;
}
