const REF_ATTRIBUTE = 'data-pynode-browser-ref';

function snapshotInPage(options) {
  const interactiveRoles = new Set(['button', 'link', 'textbox', 'checkbox', 'radio', 'combobox', 'option', 'slider', 'spinbutton', 'switch', 'tab', 'menuitem', 'searchbox']);
  const meaningfulRoles = new Set(['heading', 'form', 'navigation', 'main', 'dialog', 'alert', 'status', 'table', 'row', 'cell', 'list', 'listitem', 'img']);
  const clean = (value, limit = options.maxTextLength) => {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    return text.length > limit ? `${text.slice(0, Math.max(0, limit - 1))}…` : text;
  };
  const roleFor = element => {
    const explicit = element.getAttribute('role');
    if (explicit) return explicit.toLowerCase();
    const tag = element.tagName.toLowerCase();
    const type = (element.getAttribute('type') || '').toLowerCase();
    if (tag === 'a' && element.hasAttribute('href')) return 'link';
    if (tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset'].includes(type))) return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'option') return 'option';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'range') return 'slider';
      if (type === 'number') return 'spinbutton';
      if (!['hidden', 'image', 'file'].includes(type)) return 'textbox';
    }
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'form') return 'form';
    if (tag === 'nav') return 'navigation';
    if (tag === 'main') return 'main';
    if (tag === 'dialog') return 'dialog';
    if (tag === 'table') return 'table';
    if (tag === 'tr') return 'row';
    if (['td', 'th'].includes(tag)) return 'cell';
    if (['ul', 'ol'].includes(tag)) return 'list';
    if (tag === 'li') return 'listitem';
    if (tag === 'img') return 'img';
    return 'generic';
  };
  const labelFor = element => {
    const aria = element.getAttribute('aria-label');
    if (aria) return aria;
    const labelledBy = element.getAttribute('aria-labelledby');
    if (labelledBy) {
      const text = labelledBy.split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ');
      if (text.trim()) return text;
    }
    if (element.id) {
      const label = document.querySelector(`label[for="${CSS.escape(element.id)}"]`);
      if (label) return label.textContent;
    }
    const parentLabel = element.closest('label');
    if (parentLabel) return parentLabel.textContent;
    if (element.getAttribute('alt')) return element.getAttribute('alt');
    if (element.getAttribute('title')) return element.getAttribute('title');
    if (element.getAttribute('placeholder')) return element.getAttribute('placeholder');
    if (element.tagName.toLowerCase() === 'input' && ['button', 'submit', 'reset'].includes((element.getAttribute('type') || '').toLowerCase())) return element.value;
    return element.textContent;
  };
  const depthFor = element => {
    let depth = 0;
    let current = element.parentElement;
    while (current) {
      depth += 1;
      current = current.parentElement;
    }
    return depth;
  };
  const visible = element => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0 && (rect.width > 0 || rect.height > 0);
  };

  const nodes = [];
  let truncated = false;
  let refIndex = 0;
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT);
  let current = walker.currentNode;
  while (current) {
    if (nodes.length >= options.maxNodes) {
      truncated = true;
      break;
    }
    const element = current;
    const role = roleFor(element);
    const interactive = interactiveRoles.has(role);
    if (visible(element) && (interactive || meaningfulRoles.has(role))) {
      const depth = depthFor(element);
      if (depth <= options.maxDepth) {
        let ref;
        if (interactive) {
          refIndex += 1;
          ref = `${options.refPrefix}e${refIndex}`;
          element.setAttribute('data-pynode-browser-ref', ref);
        }
        const rect = element.getBoundingClientRect();
        const node = {
          ...(ref ? { ref } : {}),
          role,
          name: clean(labelFor(element)),
          depth,
          ...(element.getAttribute('aria-disabled') === 'true' || element.disabled ? { disabled: true } : {}),
          ...(element.checked !== undefined ? { checked: Boolean(element.checked) } : {}),
          ...(element.getAttribute('aria-expanded') ? { expanded: element.getAttribute('aria-expanded') === 'true' } : {}),
          ...(interactive && element.value !== undefined && element.type !== 'password' && element.tagName.toLowerCase() !== 'select' ? { value: clean(element.value) } : {}),
          bounds: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          },
        };
        if (node.name || interactive) nodes.push(node);
      } else {
        truncated = true;
      }
    }
    current = walker.nextNode();
  }
  return {
    url: location.href,
    title: document.title,
    readyState: document.readyState,
    nodes,
    truncated,
  };
}

function actionInPage(action) {
  const cleanText = value => String(value ?? '');
  const scrollBy = (x, y) => {
    window.scrollBy({ left: Number(x) || 0, top: Number(y) || 0, behavior: 'instant' });
    return { x: window.scrollX, y: window.scrollY };
  };
  if (action.type === 'scroll' && !action.ref) {
    return { ok: true, position: scrollBy(action.x, action.y) };
  }
  const element = document.querySelector(`[data-pynode-browser-ref="${action.ref}"]`);
  if (!element) return { ok: false, code: 'ELEMENT_NOT_FOUND', message: `Element not found: ${action.ref}` };
  const style = getComputedStyle(element);
  const rect = element.getBoundingClientRect();
  if (style.display === 'none' || style.visibility === 'hidden' || rect.width === 0 || rect.height === 0) {
    return { ok: false, code: 'ELEMENT_NOT_VISIBLE', message: `Element is not visible: ${action.ref}` };
  }
  if (action.type === 'click') {
    element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    element.click();
    return { ok: true };
  }
  if (action.type === 'type') {
    const tag = element.tagName.toLowerCase();
    const text = cleanText(action.text);
    if (element.isContentEditable) {
      element.focus();
      element.textContent = text;
    } else if (tag === 'input' || tag === 'textarea') {
      if (element.disabled || element.readOnly) return { ok: false, code: 'ELEMENT_NOT_EDITABLE', message: 'Element is not editable' };
      element.focus();
      element.value = text;
    } else {
      return { ok: false, code: 'ELEMENT_NOT_EDITABLE', message: 'Element is not editable' };
    }
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true };
  }
  if (action.type === 'select') {
    if (element.tagName.toLowerCase() !== 'select') return { ok: false, code: 'ELEMENT_NOT_EDITABLE', message: 'Element is not a select control' };
    const values = new Set(action.values || []);
    for (const option of element.options) option.selected = values.has(option.value) || values.has(option.textContent.trim());
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, value: element.value };
  }
  if (action.type === 'scroll') {
    element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    if (action.x || action.y) element.scrollBy({ left: Number(action.x) || 0, top: Number(action.y) || 0, behavior: 'instant' });
    return { ok: true };
  }
  return { ok: false, code: 'UNSUPPORTED_CAPABILITY', message: `Unsupported action: ${action.type}` };
}

function conditionInPage(condition) {
  if (condition.type === 'navigation') return document.readyState === 'complete';
  if (condition.type === 'text') return (document.body?.innerText || '').includes(condition.text || '');
  if (condition.type === 'reference') {
    const element = document.querySelector(`[data-pynode-browser-ref="${condition.ref}"]`);
    if (!element) return condition.state === 'detached';
    if (condition.state === 'hidden') {
      const rect = element.getBoundingClientRect();
      return getComputedStyle(element).display === 'none' || rect.width === 0 || rect.height === 0;
    }
    return condition.state === 'visible';
  }
  return false;
}

export function snapshotExpression(options) {
  return `(${snapshotInPage.toString()})(${JSON.stringify(options)})`;
}

export function actionExpression(action) {
  return `(${actionInPage.toString()})(${JSON.stringify(action)})`;
}

export function conditionExpression(condition) {
  return `(${conditionInPage.toString()})(${JSON.stringify(condition)})`;
}

export function metadataExpression() {
  return `({url: location.href, title: document.title, readyState: document.readyState})`;
}

export { REF_ATTRIBUTE };
