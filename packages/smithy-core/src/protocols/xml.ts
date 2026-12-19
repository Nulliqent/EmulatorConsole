/**
 * Minimal dependency-free XML builder and parser for restXml, awsQuery, and ec2Query.
 */

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

const VALID_TAG_NAME = /^[A-Za-z_][A-Za-z0-9._:-]*$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_XML_DEPTH = 64;

export function valueToXml(tagName: string, value: unknown): string {
  if (!VALID_TAG_NAME.test(tagName)) {
    throw new Error(`Invalid XML tag name: ${tagName}`);
  }
  if (value === undefined || value === null) return '';
  if (Array.isArray(value)) {
    return value.map((item) => valueToXml(tagName, item)).join('');
  }
  if (typeof value === 'object') {
    const inner = Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => valueToXml(k, v))
      .join('');
    return `<${tagName}>${inner}</${tagName}>`;
  }
  return `<${tagName}>${escapeXml(String(value))}</${tagName}>`;
}

/**
 * Parses a well-formed AWS XML response into a plain JS object.
 * Repeated sibling elements are merged into arrays.
 */
export function parseXml(xml: string): Record<string, unknown> {
  const trimmed = xml.trim();
  if (!trimmed) return {};

  // Strip XML declaration and comments
  const cleaned = trimmed
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();

  let pos = 0;

  function skipWs(): void {
    while (pos < cleaned.length && /\s/.test(cleaned[pos])) pos++;
  }

  function appendChildNode(
    children: Record<string, unknown>,
    child: { name: string; value: unknown },
  ): void {
    if (child.name in children) {
      const existing = children[child.name];
      if (Array.isArray(existing)) {
        existing.push(child.value);
      } else {
        children[child.name] = [existing, child.value];
      }
    } else {
      children[child.name] = child.value;
    }
  }

  function parseOpeningTag(): { tagName: string; selfClosing: boolean } | null {
    const gt = cleaned.indexOf('>', pos);
    if (gt < 0) return null;

    const rawTag = cleaned.slice(pos + 1, gt).trim();
    pos = gt + 1;

    const selfClosing = rawTag.endsWith('/');
    const tagContent = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const tagName = tagContent.split(/\s+/)[0];

    if (FORBIDDEN_KEYS.has(tagName)) {
      throw new Error(`Forbidden XML tag name: ${tagName}`);
    }
    return { tagName, selfClosing };
  }

  function parseNode(depth = 0): { name: string; value: unknown } | null {
    if (depth > MAX_XML_DEPTH) {
      throw new Error(`XML nesting exceeds max depth of ${MAX_XML_DEPTH}`);
    }
    skipWs();
    if (pos >= cleaned.length || cleaned[pos] !== '<') return null;
    if (cleaned.startsWith('</', pos)) return null;

    const open = parseOpeningTag();
    if (!open) return null;
    if (open.selfClosing) {
      return { name: open.tagName, value: '' };
    }

    const { tagName } = open;
    const children: Record<string, unknown> = Object.create(null);
    let hasChildren = false;
    let text = '';

    while (pos < cleaned.length) {
      if (cleaned.startsWith(`</${tagName}`, pos)) {
        const closeEnd = cleaned.indexOf('>', pos);
        pos = closeEnd >= 0 ? closeEnd + 1 : cleaned.length;
        break;
      }
      if (cleaned.startsWith('<![CDATA[', pos)) {
        const cdataEnd = cleaned.indexOf(']]>', pos + 9);
        if (cdataEnd >= 0) {
          text += cleaned.slice(pos + 9, cdataEnd);
          pos = cdataEnd + 3;
          continue;
        }
      }
      if (cleaned[pos] === '<') {
        const child = parseNode(depth + 1);
        if (child) {
          hasChildren = true;
          appendChildNode(children, child);
          continue;
        }
      }
      const nextLt = cleaned.indexOf('<', pos);
      const chunk = nextLt >= 0 ? cleaned.slice(pos, nextLt) : cleaned.slice(pos);
      text += unescapeXml(chunk);
      pos = nextLt >= 0 ? nextLt : cleaned.length;
    }

    return {
      name: tagName,
      value: hasChildren ? children : text.trim(),
    };
  }

  const root = parseNode(0);
  if (!root) return {};
  return { [root.name]: root.value };
}
