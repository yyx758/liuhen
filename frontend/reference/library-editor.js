/*
 * 资料库编辑器原型（frontend/reference/library-editor.html 的交互逻辑）。
 * 纯前端演示：笔记以 Markdown 字符串存在 localStorage，打开时转成可编辑的富文本，保存时再转回 Markdown，
 * 用来验证"所见即所得 + 底层仍是 Markdown"这条路是否顺手。正式实现会换成成熟的编辑器内核，不复用这里的代码。
 */
(() => {
'use strict';

// ============================================================
// 基础工具
// ============================================================
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (name, size = 16) => `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const ZW = '\u200b';
const ZWRE = /\u200b/g;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pad = n => String(n).padStart(2, '0');
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const MAX_CHARS = 50000;
const TITLE_MAX = 100;
const CATEGORY_MAX = 30;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const IMAGE_MAX = 5 * 1024 * 1024;
const isMobile = () => matchMedia('(max-width: 900px)').matches;

function debounce(fn, ms) {
  let t;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.cancel = () => clearTimeout(t);
  return d;
}
function fmtTime(ts) {
  const d = new Date(ts), now = new Date();
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `昨天 ${hm}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}
function safeDecode(s) { try { return decodeURIComponent(s); } catch { return s; } }
function splitOnce(s, sep) { const i = s.indexOf(sep); return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]; }
const fileNameOf = src => safeDecode(String(src).split(/[\\/]/).pop().split(/[?#]/)[0] || src);
const okImg = src => /^(data:image\/(png|jpe?g|gif|webp)[;,]|blob:)/i.test(src || '');

// ============================================================
// Markdown → 编辑器 HTML（只覆盖资料库会用到的子集，breaks: true 与线上渲染一致）
// ============================================================
const LIST_RE = /^(\s*)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*)|[ \t]*$)/;
const HR_RE = /^ {0,3}((?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`\s]*)[^`]*$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const INLINE_RE = /\\([\\`*_{}[\]()#+\-.!|~>])|(`+)([\s\S]*?[^`])\2(?!`)|!\[([^\]]*)\]\(([^)\s]+)\)|\[\[([^[\]\n]+?)\]\]|\[([^\]]+)\]\(([^)\s]+)\)|\*\*(?=\S)([\s\S]*?\S)\*\*|~~(?=\S)([\s\S]*?\S)~~|\*(?=[^\s*])([\s\S]*?[^\s*])\*(?!\*)/g;

const isTableStart = (line, next) => /^\s*\|.*\|\s*$/.test(line) && next !== undefined && next.includes('-') && TABLE_SEP_RE.test(next);
const isBlockStart = (line, next) => HEADING_RE.test(line) || HR_RE.test(line) || /^ {0,3}>/.test(line) || FENCE_RE.test(line) || LIST_RE.test(line) || isTableStart(line, next);
const unescapeMd = s => String(s).replace(/\\([\\`*_{}[\]()#+\-.!|~>])/g, '$1');

function mdToHtml(md) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    let m;
    if ((m = FENCE_RE.exec(line))) {
      const fence = m[1];
      const close = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}[ \\t]*$`);
      const buf = [];
      i++;
      while (i < lines.length && !close.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push(`<pre data-lang="${esc(m[2] || '')}">${esc(buf.join('\n')) || '<br>'}</pre>`);
      continue;
    }
    if ((m = HEADING_RE.exec(line))) { const lv = m[1].length; out.push(`<h${lv}>${inline(m[2] || '') || '<br>'}</h${lv}>`); i++; continue; }
    if (HR_RE.test(line)) { out.push('<hr>'); i++; continue; }
    if (/^ {0,3}>/.test(line)) {
      const buf = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) buf.push(lines[i++].replace(/^ {0,3}> ?/, ''));
      out.push(`<blockquote>${mdToHtml(buf.join('\n')) || '<p><br></p>'}</blockquote>`);
      continue;
    }
    if (LIST_RE.test(line)) { const r = parseList(lines, i); out.push(r.html); i = r.next; continue; }
    if (isTableStart(line, lines[i + 1])) { const r = parseTable(lines, i); out.push(r.html); i = r.next; continue; }
    if ((m = /^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(line))) { out.push(figureHtml(m[2], unescapeMd(m[1]))); i++; continue; }
    const buf = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i], lines[i + 1])) buf.push(lines[i++]);
    out.push(`<p>${buf.map(l => inline(l.trim())).join('<br>')}</p>`);
  }
  return out.join('');
}

function parseList(lines, i) {
  const items = [];
  while (i < lines.length) {
    const line = lines[i];
    const m = LIST_RE.exec(line);
    if (m && !HR_RE.test(line)) {
      items.push({ indent: m[1].replace(/\t/g, '    ').length, ordered: /\d/.test(m[2]), start: parseInt(m[2], 10), text: m[3] || '' });
      i++;
      continue;
    }
    if (!line.trim()) {
      let j = i;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j < lines.length && LIST_RE.test(lines[j]) && !HR_RE.test(lines[j])) { i = j; continue; }
      break;
    }
    if (items.length && /^\s+\S/.test(line) && !isBlockStart(line.trim())) { items[items.length - 1].text += '\n' + line.trim(); i++; continue; }
    break;
  }
  return { html: buildList(items), next: i };
}

function buildList(items) {
  let html = '';
  const stack = [];
  for (const it of items) {
    const tag = it.ordered ? 'ol' : 'ul';
    const open = () => `<${tag}${it.ordered && it.start > 1 ? ` start="${it.start}"` : ''}>`;
    let top = stack[stack.length - 1];
    if (!top || it.indent > top.indent + 1) { html += open(); stack.push({ indent: it.indent, tag }); }
    else {
      while (stack.length > 1 && it.indent < stack[stack.length - 1].indent - 1) html += `</li></${stack.pop().tag}>`;
      html += '</li>';
      top = stack[stack.length - 1];
      if (top.tag !== tag) { html += `</${top.tag}>${open()}`; top.tag = tag; }
    }
    html += `<li>${it.text.split('\n').map(inline).join('<br>') || '<br>'}`;
  }
  while (stack.length) html += `</li></${stack.pop().tag}>`;
  return html;
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
}
function parseTable(lines, i) {
  const head = splitRow(lines[i]);
  i += 2;
  const rows = [];
  while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(splitRow(lines[i++]));
  const cell = (tag, text) => `<${tag}>${inline(text || '') || '<br>'}</${tag}>`;
  const html = `<table><thead><tr>${head.map(c => cell('th', c)).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${head.map((_, k) => cell('td', r[k])).join('')}</tr>`).join('')}</tbody></table>`;
  return { html, next: i };
}

function inline(src) {
  const re = new RegExp(INLINE_RE.source, 'g');
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(src))) {
    out += esc(src.slice(last, m.index));
    last = re.lastIndex;
    if (m[1] !== undefined) out += esc(m[1]);
    else if (m[2] !== undefined) { let c = m[3]; if (/^ [\s\S]* $/.test(c) && c.trim()) c = c.slice(1, -1); out += `<code>${esc(c)}</code>`; }
    else if (m[5] !== undefined) out += inlineImage(m[5], unescapeMd(m[4]));
    else if (m[6] !== undefined) out += wikiLink(m[6]);
    else if (m[8] !== undefined) out += linkHtml(m[7], m[8]);
    else if (m[9] !== undefined) out += `<strong>${inline(m[9])}</strong>`;
    else if (m[10] !== undefined) out += `<s>${inline(m[10])}</s>`;
    else if (m[11] !== undefined) out += `<em>${inline(m[11])}</em>`;
  }
  return out + esc(src.slice(last));
}

function wikiLink(inner) {
  const [left, label] = splitOnce(inner, '|');
  const [target, section] = splitOnce(left, '#');
  return docLinkHtml(unescapeMd(target).trim(), unescapeMd(section).trim(), unescapeMd(label).trim());
}
function linkHtml(text, href) {
  // 指向 .md 的相对链接按互链处理（与后端 D27 一致），保存时保持原来的写法。
  const md = /^(?![a-z][a-z0-9+.-]*:)([^#?]*\.md)(?:#(.*))?$/i.exec(href);
  if (md) {
    const name = safeDecode(md[1].split('/').pop().replace(/\.md$/i, ''));
    return docLinkHtml(name, safeDecode(md[2] || ''), unescapeMd(text), href);
  }
  const safe = /^(https?:|mailto:|#|\/(?!\/))/i.test(href) ? href : '#';
  return `<a href="${esc(safe)}">${inline(text)}</a>`;
}
function docLinkHtml(target, section = '', label = '', rawHref = '') {
  const doc = findByTitle(target);
  const shown = label || (section ? `${target} › ${section}` : target);
  return `<a class="doc-link${doc ? '' : ' unresolved'}" contenteditable="false" data-target="${esc(target)}" data-section="${esc(section)}" data-label="${esc(label)}"${rawHref ? ` data-href="${esc(rawHref)}"` : ''}${doc ? '' : ' title="资料库里没有这篇笔记"'}>${ic('file', 13)}<span>${esc(shown)}</span></a>`;
}
function inlineImage(src, alt) {
  if (okImg(src)) return `<img class="inline-img" src="${esc(src)}" alt="${esc(alt)}">`;
  return `<span class="img-ref" contenteditable="false" data-src="${esc(src)}" data-alt="${esc(alt)}">[图片：${esc(alt || fileNameOf(src))}]</span>`;
}
function figureHtml(src, alt, { extra = '', uploading = false } = {}) {
  if (!okImg(src)) {
    return `<figure class="img-block missing" contenteditable="false" data-src="${esc(src)}"${extra}><div class="missing-box">${ic('image', 17)}<span>图片未上传：${esc(fileNameOf(src))}</span></div><figcaption contenteditable="true" data-placeholder="图片说明">${esc(alt)}</figcaption></figure>`;
  }
  return `<figure class="img-block${uploading ? ' uploading' : ''}" contenteditable="false"${extra}><img src="${esc(src)}" alt=""><figcaption contenteditable="true" data-placeholder="写一句图片说明，AI 只能通过说明找到这张图">${esc(alt)}</figcaption></figure>`;
}

// ============================================================
// 编辑器 HTML → Markdown（保存、Markdown 源码面板、粘贴网页内容时清理格式都用它）
// ============================================================
const BLOCK_TAGS = new Set('P DIV H1 H2 H3 H4 H5 H6 UL OL LI BLOCKQUOTE PRE HR TABLE THEAD TBODY TFOOT TR TD TH FIGURE FIGCAPTION SECTION ARTICLE HEADER FOOTER MAIN ASIDE NAV DL DT DD ADDRESS DETAILS SUMMARY'.split(' '));
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'META', 'LINK', 'TITLE', 'NOSCRIPT', 'TEMPLATE', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'svg', 'SVG', 'IFRAME', 'OBJECT']);

function htmlToMd(root, opts = {}) { return blocksMd(root, opts).replace(/\n{3,}/g, '\n\n').trim(); }

const trimLines = s => s.replace(/^\s+|\s+$/g, '');
function lineEscape(s) {
  return s.split('\n').map(l => l
    .replace(/^(\s*)((?:-\s*){3,}$)/, '$1\\$2')
    .replace(/^(\s*)(#{1,6})(?=\s|$)/, '$1\\$2')
    .replace(/^(\s*)>/, '$1\\>')
    .replace(/^(\s*)([-+])(?=\s)/, '$1\\$2')
    .replace(/^(\s*)(\d+)([.)])(?=\s)/, '$1$2\\$3')
    .replace(/^(\s*)(`{3,}|~{3,})/, '$1\\$2')
    .replace(/^(\s*)\|/, '$1\\|')).join('\n');
}
function blocksMd(container, opts) {
  const parts = [];
  let run = [];
  const flush = () => {
    if (!run.length) return;
    const s = lineEscape(trimLines(inlineNodes(run, opts)));
    if (s.trim()) parts.push(s);
    run = [];
  };
  for (const n of container.childNodes) {
    if (n.nodeType === 1 && SKIP_TAGS.has(n.tagName)) continue;
    if (n.nodeType === 1 && BLOCK_TAGS.has(n.tagName)) { flush(); const s = blockMd(n, opts); if (s && s.trim()) parts.push(s); }
    else if (n.nodeType === 1 || n.nodeType === 3) run.push(n);
  }
  flush();
  return parts.join('\n\n');
}
const hasBlockChild = el => Array.from(el.children).some(c => BLOCK_TAGS.has(c.tagName));
function blockMd(el, opts) {
  const t = el.tagName;
  if (/^H[1-6]$/.test(t)) { const s = trimLines(inlineMd(el, opts)).replace(/\n+/g, ' '); return s ? `${'#'.repeat(+t[1])} ${s}` : ''; }
  switch (t) {
    case 'P': return lineEscape(trimLines(inlineMd(el, opts)));
    case 'UL': case 'OL': return listMd(el, '', opts);
    case 'LI': { const ul = document.createElement('ul'); ul.appendChild(el.cloneNode(true)); return listMd(ul, '', opts); }
    case 'BLOCKQUOTE': { const inner = blocksMd(el, opts); return inner ? inner.split('\n').map(l => (l ? `> ${l}` : '>')).join('\n') : ''; }
    case 'PRE': {
      const code = preText(el).replace(/\n+$/, '');
      const codeEl = el.querySelector('code');
      const lang = (el.dataset && el.dataset.lang) || (/language-([\w+#-]+)/.exec(codeEl ? codeEl.className : '') || [])[1] || '';
      const fence = /```/.test(code) ? '~~~' : '```';
      return `${fence}${lang}\n${code}\n${fence}`;
    }
    case 'HR': return '---';
    case 'TABLE': case 'THEAD': case 'TBODY': case 'TFOOT': case 'TR': return tableMd(el, opts);
    case 'FIGURE': return figureMd(el, opts);
    case 'TD': case 'TH': case 'FIGCAPTION': case 'DT': case 'DD': case 'SUMMARY': return lineEscape(trimLines(inlineMd(el, opts)));
    default: return hasBlockChild(el) ? blocksMd(el, opts) : lineEscape(trimLines(inlineMd(el, opts)));
  }
}
function preText(el) {
  let s = '';
  el.childNodes.forEach(n => {
    if (n.nodeType === 3) s += n.nodeValue;
    else if (n.nodeType !== 1) return;
    else if (n.tagName === 'BR') s += '\n';
    else if (n.tagName === 'DIV' || n.tagName === 'P') { if (s && !s.endsWith('\n')) s += '\n'; s += preText(n); if (!s.endsWith('\n')) s += '\n'; }
    else s += preText(n);
  });
  return s.replace(ZWRE, '').replace(/\u00a0/g, ' ');
}
const escAlt = s => String(s).replace(/([[\]\\])/g, '\\$1');
function figureMd(el, opts) {
  const img = el.querySelector('img');
  const src = el.dataset.src || (img && img.getAttribute('src')) || '';
  const cap = ((el.querySelector('figcaption') || {}).textContent || (img && img.getAttribute('alt')) || '').replace(ZWRE, '').replace(/\s+/g, ' ').trim();
  if (!src) return '';
  if (el.classList.contains('uploading')) { opts.uploading = true; return ''; }
  if (opts.paste && !okImg(src)) { opts.dropped = (opts.dropped || 0) + 1; return ''; }
  return `![${escAlt(cap)}](${src})`;
}
function listMd(list, indent, opts) {
  const ordered = list.tagName === 'OL';
  let n = parseInt(list.getAttribute('start') || '1', 10) || 1;
  const lines = [];
  let lastIndent = indent + '  ';
  for (const child of list.children) {
    if (child.tagName === 'UL' || child.tagName === 'OL') { const s = listMd(child, lastIndent, opts); if (s) lines.push(s); continue; }
    if (child.tagName !== 'LI') continue;
    const marker = ordered ? `${n++}.` : '-';
    const childIndent = indent + ' '.repeat(marker.length + 1);
    lastIndent = childIndent;
    const inl = [];
    const nested = [];
    for (const c of child.childNodes) (c.nodeType === 1 && (c.tagName === 'UL' || c.tagName === 'OL') ? nested : inl).push(c);
    const text = trimLines(inlineNodes(inl, opts)).replace(/\n{2,}/g, '\n').split('\n').map((l, k) => (k ? childIndent + l : l)).join('\n');
    lines.push(`${indent}${marker}${text ? ' ' + text : ''}`);
    for (const sub of nested) { const s = listMd(sub, childIndent, opts); if (s) lines.push(s); }
  }
  return lines.join('\n');
}
function tableMd(el, opts) {
  const rows = Array.from(el.querySelectorAll('tr')).map(tr => Array.from(tr.children)
    .filter(c => c.tagName === 'TD' || c.tagName === 'TH')
    .map(c => trimLines(inlineMd(c, opts)).replace(/\n+/g, ' ').replace(/\|/g, '\\|')));
  if (!rows.length) return '';
  const w = Math.max(...rows.map(r => r.length));
  if (!w) return '';
  rows.forEach(r => { while (r.length < w) r.push(''); });
  const line = r => `| ${r.join(' | ')} |`;
  return [line(rows[0]), `| ${rows[0].map(() => '---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n');
}
const inlineMd = (el, opts) => inlineNodes(el.childNodes, opts);
function wrapMark(mark, inner) {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
  return m[2] ? `${m[1]}${mark}${m[2]}${mark}${m[3]}` : inner;
}
function escText(t) {
  return t.replace(ZWRE, '').replace(/\u00a0/g, ' ').replace(/[\\`*]/g, '\\$&').replace(/\[\[/g, '\\[\\[').replace(/~~/g, '\\~\\~');
}
function docLinkMd(a) {
  const label = a.dataset.label || '';
  if (a.dataset.href) return `[${label || a.dataset.target}](${a.dataset.href})`;
  const sec = a.dataset.section ? `#${a.dataset.section}` : '';
  return `[[${a.dataset.target}${sec}${label ? `|${label}` : ''}]]`;
}
function inlineNodes(nodes, opts) {
  let s = '';
  for (const n of nodes) {
    if (n.nodeType === 3) { s += escText(n.nodeValue); continue; }
    if (n.nodeType !== 1 || SKIP_TAGS.has(n.tagName)) continue;
    const t = n.tagName;
    if (t === 'BR') { s += '\n'; continue; }
    if (n.classList.contains('doc-link')) { s += docLinkMd(n); continue; }
    if (n.classList.contains('img-ref')) { s += `![${escAlt(n.dataset.alt || '')}](${n.dataset.src})`; continue; }
    const style = n.getAttribute('style') || '';
    switch (t) {
      case 'STRONG': case 'B':
        s += /font-weight:\s*(normal|[1-4]00)/i.test(style) ? inlineMd(n, opts) : wrapMark('**', inlineMd(n, opts));
        break;
      case 'EM': case 'I': s += wrapMark('*', inlineMd(n, opts)); break;
      case 'S': case 'STRIKE': case 'DEL': s += wrapMark('~~', inlineMd(n, opts)); break;
      case 'CODE': case 'KBD': case 'SAMP': {
        const c = n.textContent.replace(ZWRE, '').replace(/\u00a0/g, ' ');
        if (c) { const f = c.includes('`') ? '``' : '`'; const p = /^`|`$/.test(c) ? ' ' : ''; s += f + p + c + p + f; }
        break;
      }
      case 'A': {
        const href = n.getAttribute('href') || '';
        const txt = trimLines(inlineMd(n, opts));
        s += href && !/^javascript:/i.test(href) ? `[${txt || href}](${href.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29')})` : txt;
        break;
      }
      case 'IMG': {
        const src = n.getAttribute('src') || '';
        if (opts.paste && !okImg(src)) { opts.dropped = (opts.dropped || 0) + 1; break; }
        if (src) s += `![${escAlt(n.getAttribute('alt') || '')}](${src})`;
        break;
      }
      case 'SPAN': case 'FONT': case 'U': case 'MARK': case 'SUB': case 'SUP': case 'SMALL': case 'BIG': case 'LABEL': case 'ABBR': case 'CITE': case 'Q': {
        let inner = inlineMd(n, opts);
        if (opts.paste && /font-weight:\s*(bold|[6-9]00)/i.test(style)) inner = wrapMark('**', inner);
        if (opts.paste && /font-style:\s*italic/i.test(style)) inner = wrapMark('*', inner);
        s += inner;
        break;
      }
      default: s += BLOCK_TAGS.has(t) ? `\n${inlineMd(n, opts)}\n` : inlineMd(n, opts);
    }
  }
  return s;
}
/** 按小节切开的文字，搜索结果显示"小节路径 + 命中摘要"。 */
function docSections(md) {
  const t = document.createElement('template');
  t.innerHTML = mdToHtml(md);
  const out = [];
  const path = [];
  for (const el of t.content.children) {
    const h = /^H([1-6])$/.exec(el.tagName);
    const text = el.textContent.replace(ZWRE, '');
    if (h) {
      const lv = +h[1];
      while (path.length && path[path.length - 1].lv >= lv) path.pop();
      path.push({ lv, text: text.trim() });
    }
    out.push({ path: path.map(p => p.text), text });
  }
  return out;
}

// ============================================================
// 数据：示例笔记、本地存储
// ============================================================
const STORE_KEY = 'liuhen-library-proto-v1';
const SETTINGS_KEY = 'liuhen-library-proto-settings-v2';
const UI_KEY = 'liuhen-library-proto-ui-v1';
// 已定方案（2026-12-02）：先阅读后编辑、自动保存、左侧目录为"分类 + 子笔记"，不再提供切换。
const DEFAULT_SETTINGS = { width: 'normal', aside: 'outline' };

const SEED = {
  ai: `## 核心原则

1. **人负责决策，AI 负责执行**：需求理解、架构取舍、上线判断由人来做。
2. **验证比生成更重要**：生成代码的成本很低，确认它是对的才是真正的成本。
3. **持续沉淀**：同类问题纠正两次以上就写进规则，高频操作固化成命令。

## 阶段 0：工程基础

- **项目规则文件**：技术栈、常用命令、代码约定、禁止修改的区域
- **一键检查**：lint、类型检查、测试合成一条命令，作为 AI 自我验证的入口
- **自动化钩子**：改完文件自动格式化，结束前自动跑测试

## 阶段 1：任务分级

| 类型 | 例子 | 做法 |
| --- | --- | --- |
| 小而明确 | 修 bug、加字段 | 直接执行，审查 diff |
| 中等规模 | 新功能、模块重构 | 先出计划再执行 |
| 大或需求模糊 | 新模块、技术选型 | 先讨论方案，写成文档再拆任务 |

所有类型都以测试通过为完成标准，而不是以 AI 说"完成了"为准。

## 阶段 2：先计划，后执行

1. 明确目标与验收标准
2. 让 AI 阅读相关代码，输出修改方案，先不动代码
3. 审查方案后再执行，小步提交`,
  review: `每场面试结束当天写完，越早越准。

## 基本信息

- 公司 / 岗位：
- 轮次：
- 时间：

## 被问到的问题

1.
2.

## 答得不好的地方

> 只写事实：哪道题卡住了、卡在哪一步。

## 下次要补的知识点

- [[Redis 持久化]]
- [[分布式锁]]`,
  redis: `Redis 是内存数据库，持久化决定了**重启或宕机后能恢复多少数据**。常用的有三种：RDB 快照、AOF 日志，以及两者结合的混合持久化。

## RDB 快照

按配置的时间间隔，把内存数据整体写成一个二进制文件。

- 触发方式：\`save\` 规则自动触发，或手动执行 \`BGSAVE\`
- \`BGSAVE\` 会 fork 子进程写文件，主进程继续处理请求
- 恢复快，但两次快照之间的写入会丢失

## AOF 日志

把每条写命令追加到日志文件，重启时按顺序重放。

~~~conf
appendonly yes
appendfsync everysec
~~~

\`appendfsync\` 的三个选项：

| 选项 | 含义 | 宕机时最多丢失 |
| --- | --- | --- |
| always | 每条写命令都刷盘 | 几乎不丢 |
| everysec | 每秒刷盘一次 | 约 1 秒的数据 |
| no | 交给操作系统决定 | 取决于系统 |

日志会越来越大，所以需要 **AOF 重写**：根据当前内存状态，生成一份最精简的命令集合。

## 混合持久化

Redis 4.0 起可以开启 \`aof-use-rdb-preamble\`：重写时先写一段 RDB 格式的全量数据，后面再追加增量命令，兼顾恢复速度和数据完整性。

## 面试怎么答

1. 先讲两种方式的原理和取舍
2. 再讲生产环境通常用 AOF + everysec，并开启混合持久化
3. 最后补一句：持久化不等于高可用，还需要主从复制和哨兵

> 分布式锁依赖 Redis 时，宕机丢数据会影响锁的安全性，见 [[分布式锁#Redlock 的争议]]。`,
  lock: `多个服务实例需要互斥访问同一资源时使用。核心要求：**互斥、不死锁、谁加的锁谁来解**。

## 基于 Redis

最简单的写法是一条命令同时完成加锁和设置过期时间：

~~~
SET lock:order:1001 <随机值> NX PX 30000
~~~

- \`NX\`：键不存在时才设置，保证互斥
- \`PX 30000\`：30 秒后自动过期，避免持有者宕机导致死锁
- 随机值：解锁时先比对再删除，用 Lua 脚本保证原子性

业务执行时间可能超过过期时间，可以用 Redisson 的看门狗自动续期，见 [[Redisson 看门狗]]。

## Redlock 的争议

Redlock 向多个独立的 Redis 节点加锁，过半成功才算拿到锁。争议在于它依赖各节点时钟大致同步，而且进程暂停（如 GC）期间锁可能已经过期。对正确性要求高的场景，通常改用 ZooKeeper，或在资源侧校验 fencing token。

## 基于 ZooKeeper

- 创建临时顺序节点，序号最小的获得锁
- 会话断开时临时节点自动删除，不会死锁
- 性能低于 Redis，适合对一致性要求更高的场景

## 怎么选

| 场景 | 选择 |
| --- | --- |
| 高并发，能容忍极少数情况下锁失效 | Redis |
| 强一致，宁可慢一点 | ZooKeeper |`,
  watchdog: `Redisson 加锁时如果**没有指定租期**，会启动看门狗：锁默认 30 秒过期，每隔 10 秒（过期时间的三分之一）检查一次，持有者还在就续期到 30 秒。

- 指定了 \`leaseTime\` 就不会启动看门狗
- 持有锁的客户端宕机后不再续期，锁最终自然过期
- 解锁时取消续期任务

回到总览：[[分布式锁]]`,
  nginx: `## 最小配置

~~~nginx
server {
    listen 80;
    server_name example.com;

    location /api/ {
        proxy_pass http://127.0.0.1:8000/;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
~~~

## proxy_pass 结尾的斜杠

- 有斜杠：\`/api/users\` 转发为 \`/users\`
- 没有斜杠：原样转发为 \`/api/users\`

## SSE 需要关闭缓冲

流式输出（SSE）经过 Nginx 时要加 \`proxy_buffering off;\`，否则内容会攒到一起才返回。`,
  proposal: `Agent 对任务的**修改和删除**不直接执行，而是生成提案，由用户确认。

## 为什么这样设计

- 模型可能误解意图，删除类操作一旦执行很难挽回
- 确认环节让用户看到"将要发生什么"，操作可解释
- 每一步都写入只追加的审计日志，事后可追溯

## 提案的状态

| 状态 | 含义 |
| --- | --- |
| pending | 等待用户确认，10 分钟内有效 |
| executed | 已确认并执行 |
| cancelled | 用户取消 |
| expired | 超时未处理 |
| replaced | 用户手动改了任务，提案作废 |

## 并发处理

确认和取消通过数据库事务里的**条件状态转换**竞争：

~~~sql
UPDATE pending_actions
SET status = 'executed'
WHERE id = :id AND status = 'pending';
~~~

影响行数为 0，说明已经被别的请求处理过。`,
  quotes: `> 好的设计是尽可能少的设计。
> —— 迪特·拉姆斯

少不是做得少，而是只留下必要的部分。

---

> 过早优化是万恶之源。
> —— 高德纳`,
};

function seed() {
  const now = Date.now();
  const H = 3600e3;
  const rows = [
    [1, 'AI 辅助开发工作流', '秋招', null, SEED.ai, 26],
    [2, '面试复盘模板', '秋招', null, SEED.review, 50],
    [3, 'Redis 持久化', '学习', null, SEED.redis, 2],
    [4, '分布式锁', '学习', null, SEED.lock, 5],
    [5, 'Redisson 看门狗', '学习', 4, SEED.watchdog, 30],
    [6, 'Nginx 反向代理配置', '学习', null, SEED.nginx, 120],
    [7, '留痕：提案确认机制', '项目', null, SEED.proposal, 72],
    [8, '读书摘录', null, null, SEED.quotes, 200],
  ];
  return {
    nextId: rows.length + 1,
    docs: rows.map(([id, title, category, parentId, md, ago]) => ({ id, title, category, parentId, md, version: 1, createdAt: now - (300 - id) * H, updatedAt: now - ago * H })),
  };
}

function readJson(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } }
function writeJson(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } }

let settings = { ...DEFAULT_SETTINGS, ...(readJson(SETTINGS_KEY) || {}) };
let ui = { collapsed: {}, collapsedDocs: {}, sidebarCollapsed: false, tipDismissed: false, captionHint: false, ...(readJson(UI_KEY) || {}) };
let db = readJson(STORE_KEY) || seed();

function persist() { if (!writeJson(STORE_KEY, db)) toast('浏览器本地存储空间不足（原型把图片存在本地），请删掉几张大图再试。'); }
const saveSettings = () => writeJson(SETTINGS_KEY, settings);
const saveUi = () => writeJson(UI_KEY, ui);
const getDoc = id => db.docs.find(d => d.id === id);
const liveTitleOf = d => (session && session.id === d.id ? session.title : d.title);
const liveCategoryOf = d => (session && session.id === d.id ? session.category : d.category);
function findByTitle(title) {
  const t = String(title || '').trim();
  if (!t) return null;
  return db.docs.filter(d => liveTitleOf(d).trim() === t).sort((a, b) => b.updatedAt - a.updatedAt)[0] || null;
}
const categories = () => [...new Set(db.docs.map(liveCategoryOf).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
const descendants = id => db.docs.filter(d => d.parentId === id).flatMap(d => [d.id, ...descendants(d.id)]);

// ============================================================
// 页面状态
// ============================================================
const state = { view: 'home', activeId: null, query: '', prevView: 'home', simulateConflict: false };
/** 当前打开的笔记：编辑状态、保存状态、尚未保存的标题和分类。 */
let session = null;
let lastRange = null;
let savedRange = null;
let pop = null;          // 斜杠菜单、互链选择器、链接编辑
let menuEl = null;       // 普通下拉菜单
let bubbleEl = null;
let selecting = false;
let composing = false;
let typing = false;
let hoverBlock = null;

const main = $('#main');
const layer = $('#layer');

// ============================================================
// 浮层：菜单、对话框、提示
// ============================================================
function position(el, anchor, align = 'left') {
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : anchor;
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  let left = align === 'right' ? r.right - w : r.left;
  left = Math.max(8, Math.min(left, innerWidth - w - 8));
  let top = r.bottom + 6;
  if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 6);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}
function closeMenu() {
  if (!menuEl) return;
  menuEl.remove();
  menuEl = null;
  $$('.menu-open').forEach(e => e.classList.remove('menu-open'));
}
function openMenu(anchor, items, { align = 'left', keepFocus = false, className = '' } = {}) {
  closeMenu();
  const el = document.createElement('div');
  el.className = `pop menu ${className}`;
  el.setAttribute('role', 'menu');
  for (const it of items) {
    if (it === '-') { el.insertAdjacentHTML('beforeend', '<div class="menu-sep"></div>'); continue; }
    if (it.type === 'label') { el.insertAdjacentHTML('beforeend', `<div class="menu-label">${esc(it.text)}</div>`); continue; }
    if (it.type === 'input') {
      const wrap = document.createElement('div');
      wrap.className = 'menu-input';
      wrap.innerHTML = `<input placeholder="${esc(it.placeholder || '')}" maxlength="${it.maxLength || 100}" value="${esc(it.value || '')}" aria-label="${esc(it.placeholder || '')}">`;
      const input = wrap.firstChild;
      input.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); const v = input.value; closeMenu(); it.onSubmit(v); }
        if (e.key === 'Escape') { e.preventDefault(); closeMenu(); }
      });
      el.appendChild(wrap);
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `menu-item${it.danger ? ' danger' : ''}`;
    b.setAttribute('role', 'menuitem');
    b.innerHTML = `${it.icon ? `<span class="mi-ic">${ic(it.icon, 15)}</span>` : ''}<span>${esc(it.label)}</span>${it.kbd ? `<span class="mi-kbd">${esc(it.kbd)}</span>` : ''}${it.checked ? `<span class="mi-check">${ic('check', 14)}</span>` : ''}`;
    if (keepFocus) b.addEventListener('mousedown', e => e.preventDefault());
    b.addEventListener('click', () => { closeMenu(); if (it.onClick) it.onClick(); });
    el.appendChild(b);
  }
  layer.appendChild(el);
  menuEl = el;
  position(el, anchor, align);
  const first = el.querySelector('input');
  if (first) { first.focus(); first.select(); }
  return el;
}
const rowAnchor = row => { const r = row.getBoundingClientRect(); return { left: r.right - 36, right: r.right, top: r.top, bottom: r.bottom }; };

function dialog({ title, body, buttons, wide = false, html = false }) {
  return new Promise(resolve => {
    const ov = document.createElement('div');
    ov.className = 'overlay';
    ov.innerHTML = `<div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="dlgTitle"><h2 id="dlgTitle">${esc(title)}</h2>${html ? body : `<p>${esc(body)}</p>`}<div class="modal-actions">${buttons.map(b => `<button type="button" class="${b.kind}" data-k="${b.key}">${esc(b.label)}</button>`).join('')}</div></div>`;
    const close = k => { ov.remove(); document.removeEventListener('keydown', onKey, true); resolve(k); };
    const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(null); } };
    ov.addEventListener('click', e => { if (e.target === ov) close(null); const k = e.target.closest('[data-k]'); if (k) close(k.dataset.k); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(ov);
    const focus = buttons.find(b => b.focus) || buttons[buttons.length - 1];
    if (focus) ov.querySelector(`[data-k="${focus.key}"]`).focus();
  });
}

let toastTimer;
function toast(msg, opt = {}) {
  const old = $('#toast');
  if (old) old.remove();
  clearTimeout(toastTimer);
  const el = document.createElement('div');
  el.className = 'toast';
  el.id = 'toast';
  el.setAttribute('role', 'status');
  el.innerHTML = `<span>${esc(msg)}</span>${opt.action ? `<button type="button">${esc(opt.action)}</button>` : ''}`;
  if (opt.action) el.querySelector('button').addEventListener('mousedown', e => { e.preventDefault(); el.remove(); opt.onAction(); });
  document.body.appendChild(el);
  toastTimer = setTimeout(() => el.remove(), opt.ms || 3800);
}
async function copyText(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg); } catch { toast('浏览器不允许直接复制，请在 Markdown 源码面板里手动选中复制。'); }
}

// ============================================================
// 左侧目录
// ============================================================
function groups() {
  const map = new Map();
  for (const d of [...db.docs].sort((a, b) => a.id - b.id)) {
    const c = liveCategoryOf(d) || '';
    if (!map.has(c)) map.set(c, []);
    map.get(c).push(d);
  }
  return [...map.keys()].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b, 'zh-CN')).map(k => [k, map.get(k)]);
}
function docRow(d, depth, kids) {
  const active = state.view === 'doc' && state.activeId === d.id;
  const title = liveTitleOf(d);
  const failed = session && session.id === d.id && session.conflict;
  return `<div class="tree-row tree-doc${active ? ' active' : ''}${kids === 'closed' ? ' collapsed' : ''}" data-doc="${d.id}" style="--depth:${depth}" title="${esc(title || '无标题文档')}"${active ? ' aria-current="page"' : ''}>
    ${kids ? `<span class="caret" data-act="toggle-doc">${ic('chevron-down', 14)}</span>` : '<span class="caret-space"></span>'}
    <span class="doc-ic">${ic('file', 15)}</span><span class="label${title ? '' : ' untitled'}">${esc(title || '无标题文档')}</span>${failed ? '<span class="dirty-dot" title="修改没有保存"></span>' : ''}
    <span class="row-actions"><button class="row-btn" type="button" data-act="new-child" title="新建子笔记" aria-label="新建子笔记">${ic('plus', 14)}</button><button class="row-btn" type="button" data-act="doc-menu" title="更多" aria-label="更多操作">${ic('more', 14)}</button></span>
  </div>`;
}
/** 同一分类下按父子关系排成树；父笔记在别的分类时，子笔记在本分类里作为顶层显示。 */
function renderDocs(docs, depth) {
  const ids = new Set(docs.map(d => d.id));
  const rec = (d, dp) => {
    const kids = docs.filter(c => c.parentId === d.id);
    const open = !ui.collapsedDocs[d.id];
    return docRow(d, dp, kids.length ? (open ? 'open' : 'closed') : false) + (kids.length && open ? kids.map(k => rec(k, dp + 1)).join('') : '');
  };
  return docs.filter(d => !d.parentId || !ids.has(d.parentId)).map(r => rec(r, depth)).join('');
}
function renderTree() {
  const tree = $('#tree');
  $('#docCount').textContent = `${db.docs.length} 篇笔记`;
  $('#sideHome').classList.toggle('on', state.view === 'home');
  if (!db.docs.length) { tree.innerHTML = '<div class="tree-empty">还没有笔记。<br>点上方"新建笔记"写第一篇。</div>'; return; }
  tree.innerHTML = groups().map(([cat, docs]) => {
    const collapsed = !!ui.collapsed[cat];
    const active = state.view === 'category' && state.category === cat;
    return `<div class="tree-row tree-cat${collapsed ? ' collapsed' : ''}${active ? ' active' : ''}" data-cat="${esc(cat)}" style="--depth:0" role="button" aria-expanded="${!collapsed}" title="打开分类页">
      <span class="caret" data-act="toggle-cat" title="${collapsed ? '展开' : '收起'}">${ic('chevron-down', 14)}</span><span class="cat-ic">${ic('folder', 15)}</span><span class="label">${esc(cat || '未分类')}</span><span class="count">${docs.length}</span>
      <span class="row-actions"><button class="row-btn" type="button" data-act="new-in-cat" title="在「${esc(cat || '未分类')}」下新建" aria-label="在此分类下新建">${ic('plus', 14)}</button>${cat ? `<button class="row-btn" type="button" data-act="cat-menu" title="分类操作" aria-label="分类操作">${ic('more', 14)}</button>` : ''}</span>
    </div>${collapsed ? '' : renderDocs(docs, 1)}`;
  }).join('');
}
const renderTreeSoon = debounce(renderTree, 120);

function treeDocMenu(row, id) {
  const d = getDoc(id);
  row.classList.add('menu-open');
  const anchor = rowAnchor(row);
  openMenu(anchor, [
    { label: '打开', icon: 'open', onClick: () => openDoc(id) },
    { label: '重命名', icon: 'edit', onClick: () => openDoc(id, { edit: true, focusTitle: true }) },
    { label: '移动到…', icon: 'folder', onClick: () => categoryMenu(anchor, liveCategoryOf(d), c => moveDoc(id, c)) },
    { label: '新建子笔记', icon: 'plus', onClick: () => newDoc({ category: liveCategoryOf(d), parentId: id }) },
    { label: '导出为 .md', icon: 'download', onClick: () => exportDoc(id) },
    '-',
    { label: '删除', icon: 'trash', danger: true, onClick: () => deleteDoc(id) },
  ]);
}
function catMenu(row, cat) {
  row.classList.add('menu-open');
  openMenu(rowAnchor(row), [
    { label: '打开分类页', icon: 'open', onClick: () => openCategory(cat) },
    { label: '在此新建笔记', icon: 'plus', onClick: () => newDoc({ category: cat }) },
    '-',
    { type: 'label', text: '重命名分类（回车确定）' },
    { type: 'input', value: cat, maxLength: CATEGORY_MAX, placeholder: '分类名称', onSubmit: v => renameCategory(cat, v.trim()) },
  ]);
}
function categoryMenu(anchor, current, onPick) {
  const cats = categories();
  openMenu(anchor, [
    { type: 'label', text: '选择分类' },
    ...cats.map(c => ({ label: c, icon: 'book', checked: c === current, onClick: () => onPick(c) })),
    { label: '不分类', icon: 'x', checked: !current, onClick: () => onPick(null) },
    '-',
    { type: 'input', placeholder: '新分类，回车确定', maxLength: CATEGORY_MAX, onSubmit: v => { if (v.trim()) onPick(v.trim()); } },
  ]);
  const input = menuEl && menuEl.querySelector('input');
  if (input) input.blur();
}
function renameCategory(from, to) {
  if (!to || to === from) return;
  const docs = db.docs.filter(d => liveCategoryOf(d) === from);
  const now = Date.now();
  docs.forEach(d => { d.category = to; d.version++; d.updatedAt = now; });
  if (session && session.category === from) session.category = to;
  ui.collapsed[to] = ui.collapsed[from];
  persist(); saveUi();
  renderTree(); renderMeta(); renderCrumbs();
  toast(`已把 ${docs.length} 篇笔记移到「${to}」。正式实现需要批量修改接口。`);
}
function moveDoc(id, cat) {
  if (session && session.id === id) { setSessionCategory(cat); return; }
  const ids = [id, ...descendants(id)]; // 子笔记跟着一起移动
  const now = Date.now();
  ids.forEach(x => { const d = getDoc(x); d.category = cat; d.version++; d.updatedAt = now; });
  if (cat) ui.collapsed[cat] = false;
  persist(); renderTree();
  toast(`已移到「${cat || '未分类'}」。`);
}
function setSessionCategory(cat) {
  if (!session) return;
  session.category = cat;
  const now = Date.now();
  descendants(session.id).forEach(x => { const d = getDoc(x); d.category = cat; d.version++; d.updatedAt = now; });
  persist();
  if (cat) ui.collapsed[cat] = false;
  renderMeta(); renderCrumbs(); renderTree();
  markDirty();
  saveNow();
}

// ============================================================
// 资料库首页与搜索
// ============================================================
function fmtShort(ts) {
  const d = new Date(ts);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? `今天 ${hm}` : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}
const byUpdated = (a, b) => b.updatedAt - a.updatedAt;
function titleHtml(d) { const t = liveTitleOf(d); return `<span class="${t ? '' : 'untitled'}">${esc(t || '无标题文档')}</span>`; }
/** 首页的分类卡片：分类名、篇数、最近更新的 3 篇（含子笔记）。 */
function categoryCard([cat, docs]) {
  const name = cat || '未分类';
  const recent = [...docs].sort(byUpdated).slice(0, 3);
  return `<section class="cat-card">
    <div class="cat-card-head">
      <button class="cat-card-title" type="button" data-cat-open="${esc(cat)}"><span class="cat-badge">${ic(cat ? 'book' : 'folder', 16)}</span><span class="cat-name">${esc(name)}</span><span class="cat-count">${docs.length} 篇</span></button>
      <button class="icon-btn cat-add" type="button" data-cat-new="${esc(cat)}" title="在「${esc(name)}」下新建笔记" aria-label="在「${esc(name)}」下新建笔记">${ic('plus', 16)}</button>
    </div>
    <ul class="cat-docs">${recent.map(d => `<li><button type="button" data-open="${d.id}"><span class="cd-title">${titleHtml(d)}</span><span class="cd-time">${fmtShort(d.updatedAt)}</span></button></li>`).join('')}</ul>
    ${docs.length > 3 ? `<button class="cat-more" type="button" data-cat-open="${esc(cat)}">查看全部 ${docs.length} 篇${ic('chevron-right', 13)}</button>` : ''}
  </section>`;
}
function renderHome() {
  const docs = [...db.docs].sort(byUpdated);
  const gs = groups();
  const folded = Boolean(ui.recentCollapsed);
  main.innerHTML = `<div class="home"><div class="home-inner">
    <div class="home-head">
      <div><div class="kicker"><span class="dot"></span> KNOWLEDGE SPACE</div><h1 class="page-title">资料库</h1><p class="lead">把有用的内容放在一起，随时回来看一看。</p></div>
      <div class="home-actions"><button class="outline" type="button" data-act="import">${ic('upload', 15)}导入 .md</button><button class="solid" type="button" data-act="new">${ic('plus', 15)}新建笔记</button></div>
    </div>
    ${docs.length ? `
    <section class="recent${folded ? ' collapsed' : ''}" aria-label="最近编辑">
      <div class="recent-head"><span>最近编辑</span><button class="text-btn sm" type="button" data-act="toggle-recent" aria-expanded="${!folded}">${folded ? '展开' : '收起'}<span class="chev${folded ? '' : ' up'}">${ic('chevron-down', 13)}</span></button></div>
      ${folded ? '' : `<div class="recent-grid">${docs.slice(0, 6).map(d => `<button class="recent-tile" type="button" data-open="${d.id}"><span class="rt-ic">${ic('file', 16)}</span><span class="rt-text">${titleHtml(d)}<small>${esc(liveCategoryOf(d) || '未分类')} · ${fmtShort(d.updatedAt)}</small></span></button>`).join('')}</div>`}
    </section>
    <h2 class="section-title">我的分类 <small>${gs.length} 个分类 · ${docs.length} 篇笔记</small></h2>
    <div class="cat-grid">${gs.map(categoryCard).join('')}</div>`
    : `<div class="empty-state"><span class="empty-symbol">${ic('book', 22)}</span><h3>还没有笔记</h3><p>写一篇，或者导入一个 .md 文件。</p></div>`}
    <p class="privacy">在对话中提问时，相关笔记片段会发送给 AI 模型服务。</p>
  </div></div>`;
}
/** 分类页：这个分类下的全部笔记，按父子关系缩进。 */
function renderCategory() {
  const entry = groups().find(([c]) => c === state.category);
  if (!entry) { state.view = 'home'; renderHome(); return; }
  const [cat, docs] = entry;
  const ids = new Set(docs.map(d => d.id));
  const rows = [];
  const rec = (d, depth) => {
    rows.push(`<button class="dir-row" type="button" data-open="${d.id}" style="--depth:${depth}"><span class="doc-ic">${ic('file', 15)}</span><span class="dir-title">${titleHtml(d)}</span><span class="dir-time">${fmtShort(d.updatedAt)}</span></button>`);
    docs.filter(c => c.parentId === d.id).forEach(c => rec(c, depth + 1));
  };
  docs.filter(d => !d.parentId || !ids.has(d.parentId)).forEach(d => rec(d, 0));
  main.innerHTML = `<div class="home"><div class="home-inner narrow">
    <nav class="crumbs page-crumbs" aria-label="位置"><button type="button" data-act="home">资料库</button><span class="sep">/</span><span class="here">${esc(cat || '未分类')}</span></nav>
    <div class="home-head">
      <div><h1 class="page-title">${esc(cat || '未分类')}</h1><p class="lead">${docs.length} 篇笔记 · 最后更新 ${fmtTime(Math.max(...docs.map(d => d.updatedAt)))}</p></div>
      <div class="home-actions"><button class="solid" type="button" data-cat-new="${esc(cat)}">${ic('plus', 15)}在此新建</button></div>
    </div>
    <div class="dir-list">${rows.join('')}</div>
  </div></div>`;
}
function openCategory(cat) {
  leaveDocView();
  state.view = 'category';
  state.category = cat;
  ui.collapsed[cat] = false;
  saveUi();
  renderMain();
}
/** 离开文档页（去首页、分类页）：有修改就立即保存；新建后什么都没写的空白笔记不留下。 */
function leaveDocView() {
  const s = session;
  if (!s) return;
  if (s.dirty) { saveNow(s); return; }
  dropIfEmpty(s);
  if (!getDoc(s.id)) session = null;
}
function highlightHtml(text, words) {
  if (!words.length) return esc(text);
  const re = new RegExp(words.map(escRe).join('|'), 'gi');
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(text))) { out += esc(text.slice(last, m.index)) + `<mark>${esc(m[0])}</mark>`; last = re.lastIndex; }
  return out + esc(text.slice(last));
}
function snippetOf(text, word) {
  const flat = text.replace(/\s+/g, ' ').trim();
  const i = flat.toLowerCase().indexOf(word);
  const start = Math.max(0, i - 36);
  const end = Math.min(flat.length, i + word.length + 70);
  return (start > 0 ? '…' : '') + flat.slice(start, end) + (end < flat.length ? '…' : '');
}
function searchDocs(words) {
  const lw = words.map(w => w.toLowerCase());
  const res = [];
  for (const d of db.docs) {
    const title = liveTitleOf(d) || '无标题文档';
    const md = session && session.id === d.id ? serialize() : d.md;
    const titleHit = lw.some(w => title.toLowerCase().includes(w));
    const hits = [];
    for (const sec of docSections(md)) {
      const low = sec.text.toLowerCase();
      const w = lw.find(x => low.includes(x));
      if (w) hits.push({ path: sec.path, snippet: snippetOf(sec.text, w) });
    }
    if (titleHit || hits.length) res.push({ doc: d, title, hits: hits.slice(0, 3), score: (titleHit ? 10 : 0) + hits.length });
  }
  return res.sort((a, b) => b.score - a.score || b.doc.updatedAt - a.doc.updatedAt);
}
function renderSearch() {
  const words = state.query.trim().split(/\s+/).filter(Boolean).slice(0, 5);
  const results = searchDocs(words);
  const hl = esc(JSON.stringify(words));
  main.innerHTML = `<div class="home"><div class="home-inner">
    <div class="kicker"><span class="dot"></span> SEARCH</div>
    <h1 class="page-title">“${esc(state.query.trim())}”</h1>
    <p class="search-meta">${results.length ? `${results.length} 篇笔记包含这些关键词` : '没有包含这些关键词的笔记'} · 精确关键词搜索，空格分开多个词；记不清原话时，可以在对话里让小记帮你找。</p>
    ${results.map(r => `<div class="result">
      <button class="result-title" type="button" data-open="${r.doc.id}" data-hl="${hl}">${ic('file', 15)}<span>${highlightHtml(r.title, words)}</span>${liveCategoryOf(r.doc) ? `<span class="tag blue">${esc(liveCategoryOf(r.doc))}</span>` : ''}</button>
      ${r.hits.map(h => `<button class="hit" type="button" data-open="${r.doc.id}" data-hl="${hl}">${h.path.length ? `<span class="hit-path">${esc(h.path.join(' › '))}</span>` : ''}${highlightHtml(h.snippet, words)}</button>`).join('')}
    </div>`).join('')}
  </div></div>`;
}

// ============================================================
// 文档页
// ============================================================
function toolbarHtml() {
  return `
  <button class="tb" type="button" data-cmd="undo" title="撤销（Ctrl+Z）" aria-label="撤销">${ic('undo', 16)}</button>
  <button class="tb" type="button" data-cmd="redo" title="重做（Ctrl+Y）" aria-label="重做">${ic('redo', 16)}</button>
  <span class="tb-sep"></span>
  <button class="tb tb-block" type="button" data-cmd="block-menu" title="段落格式" aria-label="段落格式"><span id="tbBlockLabel">正文</span>${ic('chevron-down', 13)}</button>
  <span class="tb-sep"></span>
  <button class="tb" type="button" data-cmd="bold" title="加粗（Ctrl+B）" aria-label="加粗"><span class="g-b">B</span></button>
  <button class="tb" type="button" data-cmd="italic" title="斜体（Ctrl+I）" aria-label="斜体"><span class="g-i">I</span></button>
  <button class="tb" type="button" data-cmd="strikeThrough" title="删除线（Ctrl+Shift+X）" aria-label="删除线"><span class="g-s">S</span></button>
  <button class="tb" type="button" data-cmd="code" title="行内代码（Ctrl+E）" aria-label="行内代码">${ic('code', 16)}</button>
  <span class="tb-sep"></span>
  <button class="tb" type="button" data-cmd="ul" title="无序列表" aria-label="无序列表">${ic('list', 17)}</button>
  <button class="tb" type="button" data-cmd="ol" title="有序列表" aria-label="有序列表">${ic('list-ordered', 17)}</button>
  <button class="tb" type="button" data-cmd="quote" title="引用" aria-label="引用">${ic('quote', 16)}</button>
  <button class="tb" type="button" data-cmd="codeblock" title="代码块" aria-label="代码块">${ic('codeblock', 16)}</button>
  <span class="tb-sep"></span>
  <button class="tb" type="button" data-cmd="link" title="链接（Ctrl+K）" aria-label="链接">${ic('link', 16)}</button>
  <button class="tb" type="button" data-cmd="doclink" title="链接到笔记（也可以输入 [[）" aria-label="链接到笔记"><span class="g-mono">[[ ]]</span></button>
  <button class="tb" type="button" data-cmd="image" title="图片（也可以直接粘贴或拖入）" aria-label="图片">${ic('image', 16)}</button>
  <button class="tb" type="button" data-cmd="table" title="表格" aria-label="表格">${ic('table', 16)}</button>
  <button class="tb" type="button" data-cmd="hr" title="分割线" aria-label="分割线">${ic('minus', 16)}</button>`;
}

function renderDoc() {
  const d = getDoc(state.activeId);
  const editing = session.editing;
  main.innerHTML = `<div class="doc-view${settings.width === 'wide' ? ' wide' : ''}">
    <header class="doc-header">
      <nav class="crumbs" id="crumbs" aria-label="位置"></nav>
      <div class="head-actions">
        <span class="save-state" id="saveState" role="status" aria-live="polite"></span>
        <span id="modeBtns" style="display:contents"></span>
        <span class="vsep"></span>
        <button class="icon-btn" type="button" data-act="aside-outline" id="btnOutline" title="大纲" aria-label="大纲">${ic('outline', 17)}</button>
        <button class="icon-btn" type="button" data-act="aside-md" id="btnMd" title="查看 Markdown 源码" aria-label="Markdown 源码">${ic('markdown', 17)}</button>
        <button class="icon-btn" type="button" data-act="doc-more" title="更多" aria-label="更多操作">${ic('more', 17)}</button>
      </div>
    </header>
    <div class="toolbar" id="toolbar" role="toolbar" aria-label="格式"${editing ? '' : ' hidden'}>${toolbarHtml()}</div>
    <div class="doc-body">
      <div class="doc-scroll" id="scroll">
        <div class="paper" id="paper">
          <div id="banners"></div>
          <h1 class="doc-title" id="title" data-placeholder="无标题文档" spellcheck="false"></h1>
          <div class="doc-meta" id="meta"></div>
          <div class="editor" id="editor" spellcheck="false" aria-label="正文"></div>
          <div class="handle" id="handle"><button type="button" data-act="h-add" title="在下方插入" aria-label="在下方插入">${ic('plus', 15)}</button><button type="button" data-act="h-menu" title="转换或删除这一段" aria-label="块操作">${ic('grip', 15)}</button></div>
        </div>
      </div>
      <aside class="doc-aside" id="aside"></aside>
    </div>
  </div>`;
  $('#title').textContent = liveTitleOf(d);
  const ed = $('#editor');
  ed.dataset.doc = String(session.id);
  ed.innerHTML = session.html != null ? session.html : (mdToHtml(d.md) || '<p><br></p>');
  session.html = null;
  ensureTrailingParagraph();
  refreshLinks();
  setEditable(editing);
  bindEditor();
  renderCrumbs(); renderMeta(); renderBanners(); applyAside(); renderModeButtons();
  if (session.scrollTop) { $('#scroll').scrollTop = session.scrollTop; session.scrollTop = 0; }
}

function setEditable(flag) {
  const ed = $('#editor');
  if (!ed) return;
  ed.contentEditable = flag ? 'true' : 'false';
  $('#title').contentEditable = flag ? 'true' : 'false';
  $$('figcaption', ed).forEach(f => { f.contentEditable = flag ? 'true' : 'false'; });
  $('#toolbar').hidden = !flag;
  if (!flag) hideHandle();
  updatePlaceholder();
}

function renderCrumbs() {
  const el = $('#crumbs');
  const d = session && getDoc(session.id);
  if (!el || !d) return;
  const parts = ['<button type="button" data-act="home">资料库</button>'];
  const cat = session.category;
  parts.push(`<span class="sep">/</span><button type="button" data-act="crumb-cat" data-cat="${esc(cat || '')}">${esc(cat || '未分类')}</button>`);
  // 同一分类里的父笔记链
  const chain = [];
  let p = d.parentId && getDoc(d.parentId);
  while (p && liveCategoryOf(p) === cat && chain.length < 5) { chain.unshift(p); p = p.parentId && getDoc(p.parentId); }
  chain.forEach(x => parts.push(`<span class="sep">/</span><button type="button" data-open="${x.id}">${esc(liveTitleOf(x) || '无标题文档')}</button>`));
  const t = session.title;
  parts.push(`<span class="sep">/</span><span class="here${t ? '' : ' untitled'}">${esc(t || '无标题文档')}</span>`);
  el.innerHTML = parts.join('');
}
function renderMeta() {
  const el = $('#meta');
  const d = session && getDoc(session.id);
  if (!el || !d) return;
  const cat = session.category;
  const label = cat || (session.editing ? '添加分类' : '未分类');
  el.innerHTML = `<button class="cat-chip${cat ? ' has' : ''}" type="button" data-act="cat-chip" ${session.editing ? 'title="设置分类"' : 'disabled'}>${ic(cat ? 'book' : 'folder', 12)}${esc(label)}</button>
    <span class="m-sep">·</span><span>最后更新 ${fmtTime(d.updatedAt)}</span><span class="m-sep">·</span><span id="wordCount"></span>`;
  updateWordCount();
}
function updateWordCount() {
  const el = $('#wordCount');
  const ed = $('#editor');
  if (!el || !ed) return;
  const n = (ed.textContent.replace(ZWRE, '').match(/\S/g) || []).length;
  el.textContent = `${n.toLocaleString()} 字`;
}
function renderBanners() {
  const el = $('#banners');
  if (!el || !session) return;
  let html = '';
  if (session.conflict) {
    html += `<div class="banner warn" role="alert">${ic('alert', 17)}<div class="b-main"><b>这篇笔记已在别处修改</b>（例如另一个浏览器标签页），你最近的修改没有保存。为了不覆盖别处的内容，自动保存已暂停。
      <div class="b-actions"><button class="outline sm" type="button" data-act="conflict-copy">${ic('copy', 14)}复制我的内容</button><button class="solid sm" type="button" data-act="conflict-reload">加载最新版本</button></div></div></div>`;
  }
  if (session.notice) {
    const n = session.notice;
    html += `<div class="banner ${n.kind}" role="status">${ic(n.kind === 'warn' ? 'alert' : 'chat', 17)}<div class="b-main">${esc(n.text)}${n.action ? `<div class="b-actions"><button class="outline sm" type="button" data-act="${n.action.act}">${esc(n.action.label)}</button></div>` : ''}</div><button class="b-close" type="button" data-act="notice-close" aria-label="关闭提示">${ic('x', 14)}</button></div>`;
  }
  if (!ui.tipDismissed && session.editing) {
    html += `<div class="paper-tip"><b>新的写法</b><div class="tip-items"><span><kbd>/</kbd> 插入内容</span><span>选中文字出现工具栏</span><span><kbd>[[</kbd> 链接其他笔记</span><span><kbd>##</kbd> 加空格等 Markdown 写法照样可用</span></div><button class="b-close" type="button" data-act="tip-close" aria-label="不再提示">${ic('x', 14)}</button></div>`;
  }
  el.innerHTML = html;
}
function renderModeButtons() {
  const el = $('#modeBtns');
  if (!el || !session) return;
  // 先阅读后编辑：阅读时显示"编辑"，编辑时显示"完成"（完成 = 立即保存并回到阅读）。
  el.innerHTML = session.editing
    ? `<button class="outline sm" type="button" data-act="done" title="保存并回到阅读">${ic('check', 14)}完成</button>`
    : `<button class="solid sm" type="button" data-act="edit">${ic('edit', 14)}编辑</button>`;
  updateSaveState();
}
function updateSaveState() {
  const el = $('#saveState');
  if (!el || !session) return;
  const s = session;
  let cls = '';
  let html = '';
  if (s.conflict) { cls = 'error'; html = `${ic('alert', 14)}<span class="s-text">保存失败</span>`; }
  else if (s.error) { cls = 'error'; html = `${ic('alert', 14)}<span class="s-text">${esc(s.error)}</span>`; }
  else if (s.saving) { cls = 'saving'; html = `${ic('loader', 14)}<span class="s-text">保存中…</span>`; }
  else if (s.waitingUpload && s.dirty) { cls = 'saving'; html = `${ic('loader', 14)}<span class="s-text">等待图片上传…</span>`; }
  else if (s.dirty) { cls = 'dirty'; html = '<span class="s-dot"></span><span class="s-text">编辑中</span>'; }
  else if (s.editing) { cls = 'ok'; html = `${ic('check', 14)}<span class="s-text">已保存</span>`; }
  el.className = `save-state ${cls}`;
  el.innerHTML = html;
  const d = getDoc(s.id);
  el.title = d ? `最后保存于 ${fmtTime(d.updatedAt)}，版本 ${d.version}` : '';
}

// ---------- 右侧：大纲 / Markdown 源码 ----------
function applyAside() {
  const aside = $('#aside');
  if (!aside) return;
  aside.className = `doc-aside as-${settings.aside}`;
  aside.hidden = settings.aside === 'none';
  $('#btnOutline').classList.toggle('on', settings.aside === 'outline');
  $('#btnMd').classList.toggle('on', settings.aside === 'markdown');
  if (settings.aside === 'outline') renderOutline();
  if (settings.aside === 'markdown') renderMdAside();
}
function setAside(v) { settings.aside = v; saveSettings(); applyAside(); }
const headingsOf = ed => $$('h1,h2,h3,h4', ed);
function renderOutline() {
  const aside = $('#aside');
  const ed = $('#editor');
  if (!aside || !ed || settings.aside !== 'outline') return;
  const hs = headingsOf(ed);
  const min = Math.min(...hs.map(h => +h.tagName[1]), 6);
  const list = hs.map((h, k) => {
    const text = h.textContent.replace(ZWRE, '').trim();
    return `<button type="button" data-h="${k}" style="--lv:${+h.tagName[1] - min}" title="${esc(text)}">${esc(text || '（空标题）')}</button>`;
  }).join('');
  aside.innerHTML = `<div class="aside-head"><span>大纲</span></div><nav class="toc" id="outline" aria-label="大纲">${list || '<div class="toc-empty">添加标题后，这里会生成大纲。<br>输入 <kbd>##</kbd> 加空格，或从 <kbd>/</kbd> 菜单选择标题。</div>'}</nav>`;
  syncOutline();
}
function syncOutline() {
  const ol = $('#outline');
  const sc = $('#scroll');
  if (!ol || !sc) return;
  const hs = headingsOf($('#editor'));
  const top = sc.getBoundingClientRect().top;
  let active = -1;
  hs.forEach((h, k) => { if (h.getBoundingClientRect().top - top <= 90) active = k; });
  if (active < 0 && hs.length) active = 0;
  $$('button', ol).forEach((b, k) => b.classList.toggle('active', k === active));
}
function renderMdAside() {
  const aside = $('#aside');
  if (!aside) return;
  aside.innerHTML = `<div class="aside-head"><span>MARKDOWN 源码</span><span style="display:flex;gap:2px"><button class="icon-btn" type="button" data-act="copy-md" title="复制" aria-label="复制 Markdown">${ic('copy', 15)}</button><button class="icon-btn" type="button" data-act="aside-close" title="关闭" aria-label="关闭">${ic('x', 15)}</button></span></div>
    <p class="aside-note">实际保存到服务器的内容（<span class="md-count" id="mdCount"></span>）。AI 检索、切片和互链都基于它；写作时不需要看它。</p>
    <pre class="md-source" id="mdSource"></pre>`;
  updateMdSource();
}
function updateMdSource() {
  const pre = $('#mdSource');
  if (!pre) return;
  const md = serialize();
  pre.textContent = md;
  const c = $('#mdCount');
  c.textContent = `${md.length.toLocaleString()} / ${MAX_CHARS.toLocaleString()} 字符`;
  c.classList.toggle('over', md.length > MAX_CHARS);
}
const refreshDerived = debounce(() => {
  if (settings.aside === 'outline') renderOutline();
  if (settings.aside === 'markdown') updateMdSource();
  updateWordCount();
}, 220);

// ============================================================
// 打开、新建、保存、删除
// ============================================================
/** 页面上的编辑器属于当前打开的笔记时才返回它（切换笔记的瞬间，页面上还是上一篇的编辑器）。 */
function liveEditor() {
  const ed = $('#editor');
  return ed && session && Number(ed.dataset.doc) === session.id ? ed : null;
}
function serialize() {
  const ed = liveEditor();
  if (ed) return htmlToMd(ed);
  if (session && session.html != null) { const t = document.createElement('div'); t.innerHTML = session.html; return htmlToMd(t); }
  const d = session && getDoc(session.id);
  return d ? d.md : '';
}
function stashEditor() {
  const ed = liveEditor();
  if (ed) { session.html = ed.innerHTML; session.scrollTop = $('#scroll').scrollTop; }
}
function renderMain() {
  closeMenu(); closePop(); hideBubble(); hideHandle();
  stashEditor();
  if (state.view === 'search' && state.query.trim()) renderSearch();
  else if (state.view === 'doc' && session && getDoc(state.activeId)) renderDoc();
  else if (state.view === 'category') renderCategory();
  else { state.view = 'home'; renderHome(); }
  renderTree();
}

async function openDoc(id, opts = {}) {
  if (session && session.id === id) {
    if (state.view !== 'doc') { state.view = 'doc'; state.activeId = id; renderMain(); }
    if (opts.edit && !session.editing) setEditing(true);
    applyOpenOpts(opts);
    return;
  }
  if (!(await confirmLeave())) return;
  const d = getDoc(id);
  if (!d) { toast('这篇笔记已经不在资料库里了。'); return; }
  state.view = 'doc';
  state.activeId = id;
  session = { id, editing: Boolean(opts.edit), dirty: false, saving: false, conflict: false, rev: 0, title: d.title, category: d.category, isNew: Boolean(opts.isNew), error: '', notice: opts.notice || null, html: null };
  if (isMobile() && !ui.sidebarCollapsed) toggleSidebar(true);
  renderMain();
  applyOpenOpts(opts);
}
function applyOpenOpts(opts) {
  if (opts.notice) { session.notice = opts.notice; renderBanners(); }
  if (opts.focusTitle) {
    const t = $('#title');
    t.focus();
    const r = document.createRange(); r.selectNodeContents(t);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  } else if (opts.locate) locate(opts.locate);
  else if (opts.highlight) highlightWords(opts.highlight);
}
async function confirmLeave() {
  const s = session;
  if (!s) return true;
  if (!s.dirty && !s.conflict && !s.saving) { dropIfEmpty(s); session = null; return true; }
  // 自动保存：离开前立即保存；只有保存失败（版本冲突、超长等）才询问。
  if (await saveNow(s)) { dropIfEmpty(s); session = null; return true; }
  const choice = await dialog({
    title: '修改没有保存',
    body: s.conflict ? '这篇笔记已在别处修改，你的修改没有保存。离开后这些修改会丢失，需要的话先复制。' : `保存没有成功${s.error ? `（${s.error}）` : ''}，离开后这些修改会丢失。`,
    buttons: [
      { key: 'stay', label: '继续编辑', kind: 'outline', focus: true },
      { key: 'discard', label: '放弃修改', kind: 'outline' },
      ...(s.conflict ? [] : [{ key: 'save', label: '重试保存', kind: 'solid' }]),
    ],
  });
  if (choice === 'save') { if (await saveNow(s)) { session = null; return true; } return false; }
  if (choice === 'discard') { clearTimeout(s.timer); dropIfEmpty(s, true); session = null; renderTree(); return true; }
  return false;
}
/** 新建后什么都没写就离开：不留下空白的"无标题文档"。 */
function dropIfEmpty(s, discarded = false) {
  const d = getDoc(s.id);
  if (d && s.isNew && !d.title.trim() && !d.md.trim() && (discarded || !s.title.trim())) {
    db.docs = db.docs.filter(x => x.id !== d.id);
    persist();
  }
}
async function newDoc({ category = null, parentId = null } = {}) {
  if (!(await confirmLeave())) return;
  const now = Date.now();
  const d = { id: db.nextId++, title: '', category, parentId, md: '', version: 1, createdAt: now, updatedAt: now };
  db.docs.push(d);
  persist();
  if (category) ui.collapsed[category] = false;
  if (parentId) ui.collapsedDocs[parentId] = false;
  saveUi();
  await openDoc(d.id, { edit: true, focusTitle: true, isNew: true });
}

function markDirty() {
  if (!session) return;
  session.rev++;
  session.dirty = true;
  session.error = '';
  clearHighlights();
  updateSaveState();
  refreshDerived();
  if (!session.conflict) {
    clearTimeout(session.timer);
    session.timer = setTimeout(() => saveNow(), 1200);
  }
}
/**
 * 模拟一次 PATCH：带版本号保存，可能遇到版本冲突（409）。
 * 已有一次保存在进行时，等它结束；期间又有修改就接着再存一次。返回"保存后是否已没有未保存的修改"。
 */
async function saveNow(s = session) {
  if (!s) return true;
  clearTimeout(s.timer);
  if (s.saving) {
    await s.saving;
    if (s.conflict) return false;
    return s.dirty ? saveNow(s) : true;
  }
  if (!s.dirty) return true;
  if (s.conflict) return false;
  const ed = liveEditor();
  if (ed && $('figure.uploading', ed)) {
    s.waitingUpload = true;
    updateSaveState();
    s.timer = setTimeout(() => saveNow(), 800);
    return false;
  }
  s.waitingUpload = false;
  const md = serialize();
  if (md.length > MAX_CHARS) { s.error = `超过 ${MAX_CHARS.toLocaleString()} 字，无法保存`; updateSaveState(); return false; }
  const rev = s.rev;
  const title = s.title.trim();
  const category = s.category;
  let finish;
  s.saving = new Promise(resolve => { finish = resolve; });
  updateSaveState();
  await sleep(350 + Math.random() * 300);
  s.saving = false;
  finish();
  if (state.simulateConflict) {
    state.simulateConflict = false;
    s.conflict = true;
    renderTweaks();
    if (session === s) { renderBanners(); updateSaveState(); renderTree(); }
    return false;
  }
  const d = getDoc(s.id);
  if (!d) return false;
  Object.assign(d, { md, title, category, updatedAt: Date.now(), version: d.version + 1 });
  if (s.rev === rev) s.dirty = false;
  persist();
  if (session === s) {
    updateSaveState(); renderMeta(); renderTree(); refreshLinks();
    if (s.dirty) s.timer = setTimeout(() => saveNow(), 500); // 保存期间又改了
  }
  return !s.dirty;
}
function flushSync() {
  const s = session;
  if (!s || !s.dirty || s.conflict) return;
  const d = getDoc(s.id);
  Object.assign(d, { md: serialize(), title: s.title.trim(), category: s.category, updatedAt: Date.now(), version: d.version + 1 });
  s.dirty = false;
  persist();
}
async function setEditing(flag) {
  if (!session) return;
  session.editing = flag;
  setEditable(flag);
  renderModeButtons(); renderMeta(); renderBanners();
  hideBubble(); closePop();
  if (flag) {
    const ed = $('#editor');
    const top = $('#scroll').getBoundingClientRect().top;
    const first = Array.from(ed.children).find(c => c.getBoundingClientRect().bottom > top + 40) || ed.firstElementChild;
    ed.focus({ preventScroll: true });
    if (first) { const r = document.createRange(); r.selectNodeContents(first); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
  }
}
async function finishEditing() {
  if (!session) return;
  if (session.conflict) {
    const choice = await dialog({
      title: '修改没有保存',
      body: '这篇笔记已在别处修改，你的修改没有保存。回到阅读会丢掉这些修改，需要的话先复制。',
      buttons: [{ key: 'stay', label: '继续编辑', kind: 'outline', focus: true }, { key: 'discard', label: '放弃修改', kind: 'outline' }],
    });
    if (choice === 'discard') { session.editing = false; reloadFromStore(); }
    return;
  }
  // 完成 = 立即保存；保存失败（如超长）时留在编辑状态，状态栏显示原因。
  if (await saveNow()) setEditing(false);
}
/** 丢弃页面上的修改，按已保存的版本重新显示（不能先暂存编辑器内容）。 */
function reloadFromStore() {
  const d = getDoc(session.id);
  const ed = liveEditor();
  if (ed) ed.dataset.doc = '';
  clearTimeout(session.timer);
  Object.assign(session, { conflict: false, dirty: false, html: null, title: d.title, category: d.category });
  renderMain();
}
async function exportDoc(id) {
  const d = getDoc(id);
  const md = session && session.id === id ? serialize() : d.md;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown;charset=utf-8' }));
  a.download = `${(liveTitleOf(d) || '无标题文档').replace(/[\\/:*?"<>|]/g, '_')}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function deleteDoc(id) {
  const d = getDoc(id);
  if (!d) return;
  const kids = db.docs.filter(x => x.parentId === id);
  const extra = kids.length ? `它下面的 ${kids.length} 篇子笔记会移到上一级。` : '';
  const choice = await dialog({
    title: `删除「${liveTitleOf(d) || '无标题文档'}」？`,
    body: `删除后无法恢复，留痕里只保留标题和长度。${extra}`,
    buttons: [{ key: 'cancel', label: '取消', kind: 'outline', focus: true }, { key: 'ok', label: '删除', kind: 'danger-solid' }],
  });
  if (choice !== 'ok') return;
  kids.forEach(k => { k.parentId = d.parentId; });
  db.docs = db.docs.filter(x => x.id !== id);
  persist();
  if (session && session.id === id) { clearTimeout(session.timer); session = null; state.view = 'home'; state.activeId = null; }
  renderMain();
  toast('笔记已删除。');
}
async function importFiles(files) {
  const mdFiles = files.filter(f => /\.(md|markdown)$/i.test(f.name));
  if (mdFiles.length !== 1) { toast('请选择一个 .md 文件（可同时选择它引用的图片）。'); return; }
  if (!(await confirmLeave())) return;
  const src = mdFiles[0];
  let text = (await src.text()).replace(/^\ufeff/, '');
  const images = files.filter(f => f !== src && IMAGE_TYPES.includes(f.type));
  const missing = [];
  for (const r of [...text.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)]) {
    if (okImg(r[2])) continue;
    const name = fileNameOf(r[2]);
    const file = images.find(f => f.name === name);
    if (file && file.size <= IMAGE_MAX) text = text.split(r[0]).join(`![${r[1]}](${await compressImage(file)})`);
    else missing.push(name);
  }
  if (text.length > MAX_CHARS) { toast(`文件超过 ${MAX_CHARS.toLocaleString()} 字，无法导入。`); return; }
  const now = Date.now();
  const d = { id: db.nextId++, title: src.name.replace(/\.(md|markdown)$/i, '').slice(0, TITLE_MAX), category: null, parentId: null, md: text, version: 1, createdAt: now, updatedAt: now };
  db.docs.push(d);
  persist();
  const notice = missing.length ? { kind: 'warn', text: `以下图片没有一起选择，引用保留原样：${[...new Set(missing)].join('、')}` } : null;
  await openDoc(d.id, { edit: true, notice });
  toast(`已导入「${d.title}」，可以直接继续编辑。`);
}

// ============================================================
// 定位与高亮（来源卡片、搜索结果进入时）
// ============================================================
function textRanges(root, needle, max = 60) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let full = '';
  while (walker.nextNode()) { const n = walker.currentNode; nodes.push({ n, start: full.length }); full += n.nodeValue; }
  const lower = full.toLowerCase();
  const q = needle.toLowerCase();
  const out = [];
  const at = pos => { for (let k = nodes.length - 1; k >= 0; k--) if (nodes[k].start <= pos) return nodes[k]; return nodes[0]; };
  let i = 0;
  while (q && (i = lower.indexOf(q, i)) >= 0 && out.length < max) {
    const a = at(i);
    const b = at(i + q.length - 1);
    const r = document.createRange();
    r.setStart(a.n, i - a.start);
    r.setEnd(b.n, i + q.length - b.start);
    out.push(r);
    i += q.length;
  }
  return out;
}
function clearHighlights() { if (window.CSS && CSS.highlights) CSS.highlights.clear(); }
function scrollToRect(rect, offset) { const sc = $('#scroll'); if (sc && rect) sc.scrollTop += rect.top - sc.getBoundingClientRect().top - offset; }
function highlightWords(words) {
  const ed = $('#editor');
  if (!ed) return;
  const ranges = words.flatMap(w => textRanges(ed, w));
  if (!ranges.length) return;
  ranges.sort((a, b) => a.compareBoundaryPoints(Range.START_TO_START, b));
  if (window.Highlight && CSS.highlights) CSS.highlights.set('search', new Highlight(...ranges));
  scrollToRect(ranges[0].getBoundingClientRect(), 160);
}
function locate({ section, quote }) {
  const ed = $('#editor');
  if (!ed) return false;
  const h = section ? $$('h1,h2,h3,h4,h5,h6', ed).find(x => x.textContent.replace(ZWRE, '').trim() === section) : null;
  const range = quote ? textRanges(ed, quote, 1)[0] : null;
  if (range) {
    scrollToRect(range.getBoundingClientRect(), 150);
    if (window.Highlight && CSS.highlights) CSS.highlights.set('locate', new Highlight(range));
  } else if (h) scrollToRect(h.getBoundingClientRect(), 24);
  return Boolean(range);
}
async function simulateLocate() {
  const d = db.docs.find(x => x.title === 'Redis 持久化');
  if (!d) { toast('示例笔记「Redis 持久化」已被删除，先在 Tweaks 里重置示例数据。'); return; }
  await openDoc(d.id);
  if (!session || session.id !== d.id) return;
  const found = locate({ section: 'AOF 日志', quote: '日志会越来越大' });
  session.notice = {
    kind: 'info',
    text: `来自对话「Redis 有哪几种持久化方式？」的来源卡片：已定位到「AOF 日志」${found ? '，引文已高亮' : '，没找到原来的引文，内容可能已修改'}。`,
    action: { act: 'back-chat', label: '返回对话' },
  };
  renderBanners();
  if (found) locate({ section: 'AOF 日志', quote: '日志会越来越大' });
}

// ============================================================
// 编辑器：选区与光标工具
// ============================================================
function setCaret(node, offset = 0) {
  const r = document.createRange();
  r.setStart(node, offset);
  r.collapse(true);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
}
function caretToEnd(el) {
  const r = document.createRange();
  r.selectNodeContents(el);
  r.collapse(false);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
}
function blockOf(node) {
  const ed = $('#editor');
  let el = node && (node.nodeType === 3 ? node.parentElement : node);
  while (el && el !== ed) {
    if (/^(P|H[1-6]|LI|PRE|TD|TH|FIGCAPTION|BLOCKQUOTE|DIV)$/.test(el.tagName)) return el;
    el = el.parentElement;
  }
  return null;
}
function caretCtx() {
  const ed = $('#editor');
  const sel = getSelection();
  if (!ed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  if (!ed.contains(range.startContainer)) return null;
  const block = blockOf(range.startContainer);
  if (!block) return null;
  const pre = document.createRange();
  pre.setStart(block, 0);
  pre.setEnd(range.startContainer, range.startOffset);
  return { ed, sel, range, block, before: pre.toString().replace(ZWRE, ''), beforeRange: pre };
}
function closestInSel(selector) {
  const sel = getSelection();
  if (!sel.rangeCount) return null;
  const n = sel.getRangeAt(0).startContainer;
  const el = n.nodeType === 3 ? n.parentElement : n;
  const hit = el && el.closest(selector);
  return hit && $('#editor').contains(hit) ? hit : null;
}
function topBlockOf(el) {
  const ed = $('#editor');
  while (el && el.parentElement !== ed) el = el.parentElement;
  return el;
}
function ensureEditorRange() {
  const ed = $('#editor');
  if (!ed) return;
  const sel = getSelection();
  if (sel.rangeCount && ed.contains(sel.getRangeAt(0).commonAncestorContainer) && ed.contains(document.activeElement)) return;
  ed.focus({ preventScroll: true });
  if (lastRange && ed.contains(lastRange.startContainer)) { sel.removeAllRanges(); sel.addRange(lastRange); }
  else caretToEnd(ed.lastElementChild || ed);
}
const isEmptyBlock = b => !b.textContent.replace(ZWRE, '').trim() && !b.querySelector('img,figure,table,hr,.doc-link');
function ensureTrailingParagraph() {
  const ed = $('#editor');
  if (!ed) return;
  if (!ed.firstElementChild || (ed.childNodes.length === 1 && ed.firstChild.nodeName === 'BR')) { ed.innerHTML = '<p><br></p>'; return; }
  const last = ed.lastElementChild;
  if (/^(PRE|TABLE|FIGURE|HR)$/.test(last.tagName)) { const p = document.createElement('p'); p.innerHTML = '<br>'; ed.appendChild(p); }
}
function refreshLinks() {
  $$('#editor a.doc-link').forEach(a => {
    const ok = Boolean(findByTitle(a.dataset.target));
    a.classList.toggle('unresolved', !ok);
    if (ok) a.removeAttribute('title'); else a.title = '资料库里没有这篇笔记';
  });
}
function updatePlaceholder() {
  const ed = $('#editor');
  if (!ed || composing) return;
  $$('.ph', ed).forEach(el => { el.classList.remove('ph'); el.removeAttribute('data-ph'); if (!el.className) el.removeAttribute('class'); });
  if (!session || !session.editing) return;
  const kids = ed.children;
  if (kids.length === 1 && kids[0].tagName === 'P' && isEmptyBlock(kids[0])) { kids[0].classList.add('ph'); kids[0].dataset.ph = '从这里开始写，输入 / 插入标题、列表、图片…'; return; }
  const sel = getSelection();
  if (!sel.isCollapsed || document.activeElement !== ed) return;
  const ctx = caretCtx();
  if (!ctx || !isEmptyBlock(ctx.block)) return;
  const b = ctx.block;
  const h = /^H([1-6])$/.exec(b.tagName);
  if (h) { b.classList.add('ph'); b.dataset.ph = `标题 ${h[1]}`; }
  else if (b.tagName === 'P' && b.parentElement === ed) { b.classList.add('ph'); b.dataset.ph = '输入 / 插入内容'; }
}

// ============================================================
// 编辑器：块格式
// ============================================================
const exec = (cmd, value) => document.execCommand(cmd, false, value);
function unwrapQuote(bq) {
  const sel = getSelection();
  const r = sel.rangeCount ? sel.getRangeAt(0) : null;
  const node = r && r.startContainer;
  const offset = r && r.startOffset;
  if ([...bq.children].some(c => BLOCK_TAGS.has(c.tagName))) bq.replaceWith(...bq.childNodes);
  else { const p = document.createElement('p'); p.append(...bq.childNodes); if (!p.firstChild) p.innerHTML = '<br>'; bq.replaceWith(p); }
  if (node && node.isConnected) setCaret(node, Math.min(offset, node.nodeType === 3 ? node.length : node.childNodes.length));
  markDirty();
}
const tableHtml = () => `<table><thead><tr><th><br></th><th><br></th><th><br></th></tr></thead><tbody><tr><td><br></td><td><br></td><td><br></td></tr><tr><td><br></td><td><br></td><td><br></td></tr></tbody></table>`;
/** 在当前块后面插入块级内容；当前块是空段落时直接替换它。 */
function insertBlocks(html) {
  const ed = $('#editor');
  const ctx = caretCtx();
  let top = ctx && topBlockOf(ctx.block);
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const nodes = [...tpl.content.childNodes];
  if (top && top.tagName === 'P' && isEmptyBlock(top)) top.replaceWith(...nodes);
  else if (top) top.after(...nodes);
  else ed.append(...nodes);
  const last = nodes[nodes.length - 1];
  let next = last.nextElementSibling;
  if (!next || next.tagName !== 'P') { next = document.createElement('p'); next.innerHTML = '<br>'; last.after(next); }
  markDirty();
  return { nodes, next };
}
function runBlock(key) {
  ensureEditorRange();
  const ctx = caretCtx();
  const block = ctx && ctx.block;
  const li = block && block.closest('li');
  const quote = block && block.closest('blockquote');
  const pre = block && block.closest('pre');
  const leaveList = () => { if (li) exec(li.parentElement.tagName === 'OL' ? 'insertOrderedList' : 'insertUnorderedList'); };
  switch (key) {
    case 'p': leaveList(); if (quote) unwrapQuote(quote); else exec('formatBlock', '<p>'); break;
    case 'h1': case 'h2': case 'h3': case 'h4':
      leaveList();
      if (quote) unwrapQuote(quote);
      exec('formatBlock', `<${key}>`);
      break;
    case 'ul': case 'ol': if (pre) exec('formatBlock', '<p>'); exec(key === 'ul' ? 'insertUnorderedList' : 'insertOrderedList'); break;
    case 'quote':
      if (quote) unwrapQuote(quote);
      else { leaveList(); if (pre) exec('formatBlock', '<p>'); exec('formatBlock', '<blockquote>'); }
      break;
    case 'code': leaveList(); if (quote) unwrapQuote(quote); exec('formatBlock', pre ? '<p>' : '<pre>'); break;
    case 'hr': { const { next } = insertBlocks('<hr>'); setCaret(next, 0); break; }
    case 'table': { const { nodes } = insertBlocks(tableHtml()); setCaret($('th', nodes[0]), 0); break; }
    case 'image': savedRange = ctx ? ctx.range.cloneRange() : null; $('#imageInput').click(); return;
    case 'doclink': if (getSelection().rangeCount && !getSelection().isCollapsed) getSelection().collapseToEnd(); exec('insertText', '[['); return;
    default: return;
  }
  ensureTrailingParagraph();
  updateToolbar();
  updatePlaceholder();
}
function toggleInlineCode() {
  const sel = getSelection();
  if (!sel.rangeCount) return;
  const code = closestInSel('code');
  if (code && !code.closest('pre')) {
    const r = document.createRange();
    r.selectNode(code);
    sel.removeAllRanges(); sel.addRange(r);
    exec('insertText', code.textContent.replace(ZWRE, ''));
    return;
  }
  if (sel.isCollapsed) {
    exec('insertHTML', `<code data-new="1">代码</code>${ZW}`);
    const el = $('#editor code[data-new]');
    if (el) { el.removeAttribute('data-new'); const r = document.createRange(); r.selectNodeContents(el); sel.removeAllRanges(); sel.addRange(r); }
    return;
  }
  exec('insertHTML', `<code>${esc(sel.toString().replace(ZWRE, ''))}</code>${ZW}`);
}
function blockLabel(b) {
  if (!b) return '正文';
  if (b.closest('pre')) return '代码块';
  const h = /^H([1-6])$/.exec(b.tagName);
  if (h) return `标题 ${h[1]}`;
  const li = b.closest('li');
  if (li) return li.parentElement.tagName === 'OL' ? '有序列表' : '无序列表';
  if (b.closest('blockquote')) return '引用';
  if (b.closest('td,th')) return '表格';
  return '正文';
}
const BLOCK_CHOICES = [
  ['p', '正文', 'type', 'Ctrl+Alt+0'], ['h1', '标题 1', null, 'Ctrl+Alt+1'], ['h2', '标题 2', null, 'Ctrl+Alt+2'], ['h3', '标题 3', null, 'Ctrl+Alt+3'],
  ['ul', '无序列表', 'list'], ['ol', '有序列表', 'list-ordered'], ['quote', '引用', 'quote'], ['code', '代码块', 'codeblock'],
];
function blockMenu(anchor, before) {
  const current = blockLabel(caretCtx() && caretCtx().block);
  openMenu(anchor, [
    { type: 'label', text: '转换为' },
    ...BLOCK_CHOICES.map(([key, label, icon, kbd]) => ({ label, icon: icon || 'type', kbd, checked: current === label, onClick: () => { if (before) before(); runBlock(key); } })),
  ], { keepFocus: true });
}
const updateToolbar = () => {
  const tb = $('#toolbar');
  if (!tb || tb.hidden) return;
  const ctx = caretCtx();
  const block = ctx && ctx.block;
  const label = $('#tbBlockLabel');
  if (label) label.textContent = blockLabel(block);
  const state = c => { try { return document.queryCommandState(c); } catch { return false; } };
  const li = block && block.closest('li');
  const on = {
    bold: Boolean(ctx) && state('bold') && !(block && /^H\d$/.test(block.tagName)),
    italic: Boolean(ctx) && state('italic'),
    strikeThrough: Boolean(ctx) && state('strikeThrough'),
    code: Boolean(ctx && closestInSel(':not(pre) > code')),
    ul: Boolean(li && li.parentElement.tagName === 'UL'),
    ol: Boolean(li && li.parentElement.tagName === 'OL'),
    quote: Boolean(block && block.closest('blockquote')),
    codeblock: Boolean(block && block.closest('pre')),
    link: Boolean(ctx && closestInSel('a')),
  };
  $$('.tb[data-cmd]', tb).forEach(b => b.classList.toggle('on', Boolean(on[b.dataset.cmd])));
};
const updateToolbarSoon = debounce(updateToolbar, 60);

function runCmd(cmd, anchor) {
  if (!session || !session.editing) return;
  ensureEditorRange();
  switch (cmd) {
    case 'undo': case 'redo': case 'bold': case 'italic': case 'strikeThrough': exec(cmd); break;
    case 'code': toggleInlineCode(); break;
    case 'ul': case 'ol': case 'quote': case 'table': case 'hr': case 'image': case 'doclink': runBlock(cmd); break;
    case 'codeblock': runBlock('code'); break;
    case 'link': openLinkEditor(); return;
    case 'block-menu': blockMenu(anchor); return;
    default: break;
  }
  updateToolbar();
}

// ============================================================
// 编辑器：键盘
// ============================================================
const BLOCK_SHORTCUTS = { '#': 'h1', '##': 'h2', '###': 'h3', '####': 'h4', '-': 'ul', '*': 'ul', '+': 'ul', '>': 'quote', '》': 'quote' };
/**
 * 段首输入 "## " 这类标记时转换成对应的块。
 * 按空格的 keydown 里先处理；中文输入法、手机键盘可能不发 keydown，所以 input 事件里再兜底一次（此时空格已经输入）。
 */
function tryBlockShortcut(e, spaceTyped = false) {
  const ctx = caretCtx();
  if (!ctx || !ctx.sel.isCollapsed) return false;
  const { block, ed } = ctx;
  if (block.parentElement !== ed || !/^(P|DIV)$/.test(block.tagName)) return false;
  let before = ctx.before.replace(/\u00a0/g, ' ');
  if (spaceTyped) { if (!/\S[ \u3000]$/.test(before)) return false; before = before.slice(0, -1); }
  let key = BLOCK_SHORTCUTS[before];
  if (!key && /^\d+[.。、]$/.test(before)) key = 'ol';
  if (!key) return false;
  if (e) e.preventDefault();
  const s = ctx.sel;
  s.removeAllRanges();
  s.addRange(ctx.beforeRange);
  exec('delete');
  runBlock(key);
  return true;
}
function preBefore(pre, range) {
  const r = document.createRange();
  r.setStart(pre, 0);
  r.setEnd(range.startContainer, range.startOffset);
  const div = document.createElement('div');
  div.appendChild(r.cloneContents());
  return preText(div);
}
function preAfter(pre, range) {
  const r = document.createRange();
  r.setStart(range.endContainer, range.endOffset);
  r.setEnd(pre, pre.childNodes.length);
  const div = document.createElement('div');
  div.appendChild(r.cloneContents());
  return preText(div);
}
function handleEnter(e) {
  const ctx = caretCtx();
  if (!ctx) return false;
  const { block, ed } = ctx;
  const pre = block.closest('pre');
  if (pre) {
    e.preventDefault();
    const before = preBefore(pre, ctx.range);
    const after = preAfter(pre, ctx.range);
    if (!after.replace(/\n/g, '') && /\n$/.test(before)) {
      // 代码块末尾连按两次回车：退出代码块
      pre.textContent = preText(pre).replace(/\n+$/, '') || '';
      if (!pre.textContent) pre.innerHTML = '<br>';
      let next = pre.nextElementSibling;
      if (!next || next.tagName !== 'P' || !isEmptyBlock(next)) { next = document.createElement('p'); next.innerHTML = '<br>'; pre.after(next); }
      setCaret(next, 0);
      markDirty();
      return true;
    }
    exec('insertLineBreak');
    return true;
  }
  if (block.parentElement === ed && /^(P|DIV)$/.test(block.tagName)) {
    const text = block.textContent.replace(ZWRE, '').trim();
    const fence = /^(```|~~~|···)\s*([\w+#-]*)$/.exec(text);
    if (fence) {
      e.preventDefault();
      const r = document.createRange(); r.selectNodeContents(block);
      ctx.sel.removeAllRanges(); ctx.sel.addRange(r);
      exec('delete');
      exec('formatBlock', '<pre>');
      const p = caretCtx() && caretCtx().block.closest('pre');
      if (p && fence[2]) p.dataset.lang = fence[2];
      ensureTrailingParagraph();
      return true;
    }
    if (/^(-{3,}|\*{3,}|_{3,}|—{2,})$/.test(text)) {
      e.preventDefault();
      const hr = document.createElement('hr');
      const p = document.createElement('p'); p.innerHTML = '<br>';
      block.replaceWith(hr, p);
      setCaret(p, 0);
      markDirty();
      return true;
    }
  }
  const bq = block.closest('blockquote');
  if (bq && isEmptyBlock(block)) {
    e.preventDefault();
    const p = document.createElement('p'); p.innerHTML = '<br>';
    if (block !== bq) { block.remove(); bq.after(p); if (!bq.textContent.trim()) bq.remove(); }
    else bq.replaceWith(p);
    setCaret(p, 0);
    markDirty();
    return true;
  }
  return false;
}
function handleBackspace(e) {
  const ctx = caretCtx();
  if (!ctx || !ctx.sel.isCollapsed || ctx.before !== '') return false;
  const { block } = ctx;
  const fig = selectedFigure();
  if (fig) return false;
  if (/^H[1-6]$/.test(block.tagName)) { e.preventDefault(); exec('formatBlock', '<p>'); return true; }
  const pre = block.closest('pre');
  if (pre && !preText(pre).trim()) { e.preventDefault(); const p = document.createElement('p'); p.innerHTML = '<br>'; pre.replaceWith(p); setCaret(p, 0); markDirty(); return true; }
  const bq = block.closest('blockquote');
  if (bq && (block === bq || block === bq.firstElementChild)) { e.preventDefault(); unwrapQuote(bq); return true; }
  return false;
}
function handleTab(e) {
  const ctx = caretCtx();
  if (!ctx) return;
  e.preventDefault();
  const { block } = ctx;
  if (block.closest('li')) { exec(e.shiftKey ? 'outdent' : 'indent'); return; }
  if (block.closest('pre')) { if (!e.shiftKey) exec('insertText', '    '); return; }
  const cell = block.closest('td,th');
  if (cell) {
    const table = cell.closest('table');
    const cells = $$('th,td', table);
    const i = cells.indexOf(cell);
    let target = cells[i + (e.shiftKey ? -1 : 1)];
    if (!target && !e.shiftKey) {
      const row = table.querySelector('tbody tr:last-child') || cell.parentElement;
      const tr = row.cloneNode(true);
      $$('td,th', tr).forEach(c => { c.innerHTML = '<br>'; });
      (table.tBodies[0] || table).appendChild(tr);
      target = tr.firstElementChild;
      markDirty();
    }
    if (target) caretToEnd(target);
  }
}
function onEditorKeydown(e) {
  if (e.isComposing || e.keyCode === 229) return;
  typing = true;
  hideHandle();
  if (popKeydown(e)) return;
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && key === 'k') { e.preventDefault(); openLinkEditor(); return; }
  if (mod && key === 'e') { e.preventDefault(); toggleInlineCode(); return; }
  if (mod && e.shiftKey && key === 'x') { e.preventDefault(); exec('strikeThrough'); return; }
  if (mod && e.altKey && /^[0-4]$/.test(e.key)) { e.preventDefault(); runBlock(e.key === '0' ? 'p' : `h${e.key}`); return; }
  const fig = selectedFigure();
  if (fig && (e.key === 'Backspace' || e.key === 'Delete')) {
    e.preventDefault();
    const r = document.createRange(); r.selectNode(fig);
    getSelection().removeAllRanges(); getSelection().addRange(r);
    exec('delete');
    ensureTrailingParagraph();
    return;
  }
  if (e.key === ' ' && !mod && tryBlockShortcut(e)) return;
  if (e.key === 'Enter' && !e.shiftKey && !mod && handleEnter(e)) return;
  if (e.key === 'Backspace' && !mod && handleBackspace(e)) return;
  if (e.key === 'Tab') handleTab(e);
}

// ============================================================
// 编辑器：输入触发（斜杠菜单、[[ 互链、行内 Markdown）
// ============================================================
const SLASH_ITEMS = [
  { group: '基础' },
  { key: 'p', label: '正文', box: 'T', kw: 'p text zw zhengwen 正文 段落 文本' },
  { key: 'h1', label: '一级标题', box: 'H1', md: '#', kw: 'h1 heading bt biaoti 标题 一级' },
  { key: 'h2', label: '二级标题', box: 'H2', md: '##', kw: 'h2 heading bt biaoti 标题 二级' },
  { key: 'h3', label: '三级标题', box: 'H3', md: '###', kw: 'h3 heading bt biaoti 标题 三级' },
  { key: 'ul', label: '无序列表', icon: 'list', md: '-', kw: 'ul list lb liebiao 列表 无序 bullet wx' },
  { key: 'ol', label: '有序列表', icon: 'list-ordered', md: '1.', kw: 'ol list lb liebiao 列表 有序 number yx' },
  { key: 'quote', label: '引用', icon: 'quote', md: '>', kw: 'quote yy yinyong 引用 blockquote' },
  { key: 'code', label: '代码块', icon: 'codeblock', md: '```', kw: 'code dm daima 代码 pre' },
  { group: '插入' },
  { key: 'image', label: '图片', icon: 'image', hint: '也可以直接粘贴或拖入', kw: 'image img tp tupian 图片 照片 截图' },
  { key: 'table', label: '表格', icon: 'table', hint: 'Tab 跳到下一格，最后一格再按 Tab 加一行', kw: 'table bg biaoge 表格' },
  { key: 'hr', label: '分割线', icon: 'minus', md: '---', kw: 'hr divider fgx fengexian 分割线 分隔' },
  { key: 'doclink', label: '链接到笔记', box: '[[', md: '[[', hint: '阅读时点一下就能跳过去', kw: 'link lj lianjie 链接 互链 笔记 doc wiki' },
];
function caretRect() {
  const sel = getSelection();
  if (!sel.rangeCount) return null;
  const r = sel.getRangeAt(0).cloneRange();
  const rects = r.getClientRects();
  if (rects.length) return rects[rects.length - 1];
  const block = blockOf(r.startContainer);
  return block ? block.getBoundingClientRect() : null;
}
function closePop() {
  if (!pop) return;
  if (pop.el) pop.el.remove();
  pop = null;
}
function openListPop(type, anchor) {
  closePop(); closeMenu(); hideBubble();
  const el = document.createElement('div');
  el.className = `pop ${type === 'slash' ? 'slash' : 'picker'}`;
  el.setAttribute('role', 'listbox');
  el.addEventListener('mousedown', e => e.preventDefault());
  el.addEventListener('click', e => { const b = e.target.closest('[data-k]'); if (b) applyPopItem(+b.dataset.k); });
  el.addEventListener('mousemove', e => { const b = e.target.closest('[data-k]'); if (b && +b.dataset.k !== pop.index) { pop.index = +b.dataset.k; markActive(); } });
  layer.appendChild(el);
  pop = { type, anchor, el, index: 0, query: '', items: [], rect: caretRect() };
  renderListPop();
}
function markActive() { $$('[data-k]', pop.el).forEach(b => b.classList.toggle('active', +b.dataset.k === pop.index)); const a = $('.active', pop.el); if (a) { const top = a.offsetTop; const el = pop.el; if (top < el.scrollTop) el.scrollTop = top - 30; else if (top + a.offsetHeight > el.scrollTop + el.clientHeight) el.scrollTop = top + a.offsetHeight - el.clientHeight + 6; } }
function renderListPop() {
  if (!pop) return;
  const q = pop.query.trim().toLowerCase();
  let html = '';
  if (pop.type === 'slash') {
    const items = SLASH_ITEMS.filter(it => it.key && (!q || `${it.kw} ${it.label}`.toLowerCase().includes(q)));
    pop.items = items;
    let k = 0;
    for (const it of SLASH_ITEMS) {
      if (it.group) { if (!q) html += `<div class="menu-label">${esc(it.group)}</div>`; continue; }
      if (!items.includes(it)) continue;
      html += `<button type="button" class="menu-item" data-k="${k++}" role="option"><span class="mi-box">${it.icon ? ic(it.icon, 15) : esc(it.box)}</span><span class="mi-text"><span>${esc(it.label)}</span>${it.hint ? `<small>${esc(it.hint)}</small>` : ''}</span>${it.md ? `<span class="mi-kbd">${esc(it.md)}</span>` : ''}</button>`;
    }
    if (!items.length) html += '<div class="slash-empty">没有匹配的内容，按 Esc 关闭</div>';
    else html += '<div class="menu-sep"></div><div class="menu-label">↑↓ 选择 · 回车确认 · Esc 关闭</div>';
  } else {
    const docs = db.docs
      .filter(d => d.id !== session.id && liveTitleOf(d))
      .filter(d => !q || liveTitleOf(d).toLowerCase().includes(q))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 8);
    pop.items = docs.map(d => ({ doc: d }));
    const raw = pop.query.trim();
    if (raw && !docs.some(d => liveTitleOf(d).trim() === raw)) pop.items.push({ create: raw });
    html += '<div class="menu-label">链接到笔记</div>';
    html += pop.items.map((it, k) => (it.doc
      ? `<button type="button" class="menu-item" data-k="${k}" role="option"><span class="mi-ic">${ic('file', 15)}</span><span class="mi-text"><span>${esc(liveTitleOf(it.doc))}</span><small>${esc(liveCategoryOf(it.doc) || '未分类')} · ${fmtTime(it.doc.updatedAt)}</small></span></button>`
      : `<button type="button" class="menu-item" data-k="${k}" role="option"><span class="mi-ic">${ic('plus', 15)}</span><span class="mi-text"><span>链接到「${esc(it.create)}」</span><small>还没有这篇笔记，先留一个链接，之后可以一键新建</small></span></button>`)).join('');
    if (!pop.items.length) html += '<div class="slash-empty">输入标题里的字来查找</div>';
  }
  pop.el.innerHTML = html;
  if (pop.index >= pop.items.length) pop.index = 0;
  markActive();
  if (pop.rect) position(pop.el, pop.rect);
}
function trackPop() {
  if (!pop || (pop.type !== 'slash' && pop.type !== 'picker')) return;
  const sel = getSelection();
  if (!sel.rangeCount || !sel.isCollapsed) { closePop(); return; }
  const a = pop.anchor;
  const node = sel.anchorNode;
  if (node !== a.node || !node.isConnected || sel.anchorOffset < a.offset + a.len) { closePop(); return; }
  const trig = node.nodeValue.slice(a.offset, a.offset + a.len);
  if (!a.triggers.includes(trig)) { closePop(); return; }
  const q = node.nodeValue.slice(a.offset + a.len, sel.anchorOffset).replace(ZWRE, '');
  if (pop.type === 'slash' && (/\s/.test(q) || q.length > 16)) { closePop(); return; }
  if (pop.type === 'picker' && (q.includes(']') || q.includes('】') || q.length > 40)) { closePop(); return; }
  if (pop.query !== q) { pop.query = q; pop.index = 0; renderListPop(); }
}
function removeTrigger(a) {
  const sel = getSelection();
  if (!sel.rangeCount || !a.node.isConnected) return;
  const end = sel.getRangeAt(0);
  const r = document.createRange();
  try { r.setStart(a.node, a.offset); r.setEnd(end.endContainer, end.endOffset); } catch { return; }
  sel.removeAllRanges(); sel.addRange(r);
  exec('delete');
}
function applyPopItem(k) {
  if (!pop) return;
  const it = pop.items[k];
  if (!it) return;
  const { anchor, type } = pop;
  closePop();
  removeTrigger(anchor);
  if (type === 'slash') runBlock(it.key);
  else insertDocLink(docLinkHtml(it.doc ? liveTitleOf(it.doc) : it.create));
}
/** 插入互链后把光标放到链接后面（Chrome 会把光标留在不可编辑元素之前）。 */
function insertDocLink(html) {
  exec('insertHTML', html.replace('<a class="doc-link', '<a data-new="1" class="doc-link') + ZW);
  const a = $('#editor a[data-new]');
  if (!a) return;
  a.removeAttribute('data-new');
  let t = a.nextSibling;
  if (!t || t.nodeType !== 3 || !t.nodeValue.startsWith(ZW)) { t = document.createTextNode(ZW); a.after(t); }
  setCaret(t, 1);
  refreshLinks();
}
function popKeydown(e) {
  if (!pop || (pop.type !== 'slash' && pop.type !== 'picker')) return false;
  const n = pop.items.length;
  if (e.key === 'ArrowDown' && n) { e.preventDefault(); pop.index = (pop.index + 1) % n; markActive(); return true; }
  if (e.key === 'ArrowUp' && n) { e.preventDefault(); pop.index = (pop.index - 1 + n) % n; markActive(); return true; }
  if ((e.key === 'Enter' || e.key === 'Tab') && n) { e.preventDefault(); applyPopItem(pop.index); return true; }
  if (e.key === 'Escape') {
    e.preventDefault();
    const a = pop.anchor;
    const fromHandle = pop.fromHandle;
    closePop();
    if (fromHandle) removeTrigger(a);
    return true;
  }
  return false;
}
const INLINE_RULES = [
  [/\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, 'strong'],
  [/~~([^~\s](?:[^~]*[^~\s])?)~~$/, 's'],
  [/(?:^|[^*\\])\*([^*\s](?:[^*]*[^*\s])?)\*$/, 'em', true],
  [/`([^`]+)`$/, 'code'],
  [/\[\[([^[\]]+)\]\]$/, 'wiki'],
  [/【【([^【】]+)】】$/, 'wiki'],
];
function tryInlineShortcut(node, off, before) {
  if (node.parentElement.closest('code,a')) return false;
  for (const [re, tag, lead] of INLINE_RULES) {
    const m = re.exec(before);
    if (!m) continue;
    let len = m[0].length;
    if (lead && m[0][0] !== '*') len -= 1;
    const r = document.createRange();
    r.setStart(node, off - len);
    r.setEnd(node, off);
    const sel = getSelection();
    sel.removeAllRanges(); sel.addRange(r);
    if (tag === 'wiki') insertDocLink(wikiLink(m[1]));
    else exec('insertHTML', `<${tag}>${esc(m[1])}</${tag}>${ZW}`);
    return true;
  }
  return false;
}
function checkTriggers(data) {
  if (!data || !session || !session.editing) return;
  const sel = getSelection();
  if (!sel.rangeCount || !sel.isCollapsed) return;
  const node = sel.anchorNode;
  const off = sel.anchorOffset;
  const ed = $('#editor');
  if (!node || node.nodeType !== 3 || !ed.contains(node)) return;
  if (node.parentElement.closest('pre,code,figcaption,.doc-link')) return;
  const before = node.nodeValue.slice(0, off);
  const last = data.slice(-1);
  if ((last === '/' || last === '、') && before.endsWith(last)) {
    const prev = before.slice(0, -1).replace(ZWRE, '').slice(-1);
    if (!prev || /\s/.test(prev)) { openListPop('slash', { node, offset: off - 1, len: 1, triggers: ['/', '、'] }); return; }
  }
  if ((last === '[' || last === '【') && /(\[\[|【【)$/.test(before)) { openListPop('picker', { node, offset: off - 2, len: 2, triggers: ['[[', '【【'] }); return; }
  if ((last === ' ' || last === '\u3000') && tryBlockShortcut(null, true)) return;
  if (!pop) tryInlineShortcut(node, off, before);
}

// ============================================================
// 编辑器：选区工具栏、链接、图片、粘贴
// ============================================================
function hideBubble() { if (bubbleEl) bubbleEl.hidden = true; }
function updateBubble() {
  const ed = $('#editor');
  const sel = getSelection();
  if (!ed || !session || !session.editing || !sel.rangeCount || sel.isCollapsed || (pop && pop.type !== 'link')) { hideBubble(); return; }
  const r = sel.getRangeAt(0);
  if (!ed.contains(r.commonAncestorContainer)) { hideBubble(); return; }
  const anc = r.commonAncestorContainer.nodeType === 3 ? r.commonAncestorContainer.parentElement : r.commonAncestorContainer;
  if (anc.closest('pre,figure') || !sel.toString().replace(ZWRE, '').trim()) { hideBubble(); return; }
  if (pop && pop.type === 'link') { hideBubble(); return; }
  if (!bubbleEl) {
    bubbleEl = document.createElement('div');
    bubbleEl.className = 'bubble';
    bubbleEl.setAttribute('role', 'toolbar');
    bubbleEl.innerHTML = `<button type="button" data-b="bold" title="加粗（Ctrl+B）"><span class="g-b">B</span></button><button type="button" data-b="italic" title="斜体（Ctrl+I）"><span class="g-i">I</span></button><button type="button" data-b="strikeThrough" title="删除线"><span class="g-s">S</span></button><button type="button" data-b="code" title="行内代码（Ctrl+E）">${ic('code', 15)}</button><button type="button" data-b="link" title="链接（Ctrl+K）">${ic('link', 15)}</button><span class="bsep"></span><button type="button" data-b="h1" title="一级标题"><span class="g-h">H1</span></button><button type="button" data-b="h2" title="二级标题"><span class="g-h">H2</span></button><button type="button" data-b="h3" title="三级标题"><span class="g-h">H3</span></button><button type="button" data-b="quote" title="引用">${ic('quote', 15)}</button>`;
    bubbleEl.addEventListener('mousedown', e => e.preventDefault());
    bubbleEl.addEventListener('click', e => { const b = e.target.closest('[data-b]'); if (b) bubbleAction(b.dataset.b); });
    layer.appendChild(bubbleEl);
  }
  const ctx = caretCtx();
  const block = ctx && ctx.block;
  const st = c => { try { return document.queryCommandState(c); } catch { return false; } };
  const isHeading = block && /^H\d$/.test(block.tagName);
  const on = { bold: st('bold') && !isHeading, italic: st('italic'), strikeThrough: st('strikeThrough'), code: Boolean(closestInSel('code')), link: Boolean(closestInSel('a')), h1: block && block.tagName === 'H1', h2: block && block.tagName === 'H2', h3: block && block.tagName === 'H3', quote: Boolean(block && block.closest('blockquote')) };
  $$('[data-b]', bubbleEl).forEach(b => b.classList.toggle('on', Boolean(on[b.dataset.b])));
  bubbleEl.hidden = false;
  const rect = r.getBoundingClientRect();
  const w = bubbleEl.offsetWidth;
  let top = rect.top - bubbleEl.offsetHeight - 8;
  if (top < 64) top = rect.bottom + 8;
  bubbleEl.style.top = `${top}px`;
  bubbleEl.style.left = `${Math.max(8, Math.min(rect.left + rect.width / 2 - w / 2, innerWidth - w - 8))}px`;
}
function bubbleAction(cmd) {
  switch (cmd) {
    case 'bold': case 'italic': case 'strikeThrough': exec(cmd); break;
    case 'code': toggleInlineCode(); break;
    case 'link': openLinkEditor(); return;
    case 'h1': case 'h2': case 'h3': { const ctx = caretCtx(); runBlock(ctx && ctx.block.tagName === cmd.toUpperCase() ? 'p' : cmd); break; }
    case 'quote': runBlock('quote'); break;
    default: break;
  }
  updateBubble();
  updateToolbar();
}
function normalizeUrl(u) {
  if (!u) return '';
  if (/^(https?:|mailto:|#|\/)/i.test(u)) return u;
  if (/^[\w.-]+\.[a-z]{2,}([/?#].*)?$/i.test(u)) return `https://${u}`;
  return u;
}
function openLinkEditor(existing) {
  ensureEditorRange();
  const sel = getSelection();
  if (!sel.rangeCount) return;
  const link = existing || closestInSel('a:not(.doc-link)');
  if (link) { const r = document.createRange(); r.selectNodeContents(link); sel.removeAllRanges(); sel.addRange(r); }
  const range = sel.getRangeAt(0).cloneRange();
  const text = sel.toString();
  closePop(); hideBubble(); closeMenu();
  const el = document.createElement('div');
  el.className = 'pop linkpop';
  el.innerHTML = `${text ? '' : '<input id="lpText" placeholder="链接文字" aria-label="链接文字">'}<input id="lpUrl" placeholder="粘贴链接，例如 https://…" aria-label="链接地址" value="${esc(link ? link.getAttribute('href') : '')}"><div class="lp-row"><button class="text-btn sm" type="button" data-x="cancel">取消</button><button class="solid sm" type="button" data-x="ok">确定</button></div>`;
  layer.appendChild(el);
  pop = { type: 'link', el };
  const rects = range.getClientRects();
  position(el, rects.length ? rects[rects.length - 1] : caretRect() || $('#editor').getBoundingClientRect());
  const url = $('#lpUrl', el);
  (text ? url : $('#lpText', el)).focus();
  const done = ok => {
    const href = normalizeUrl(url.value.trim());
    const label = $('#lpText', el) ? $('#lpText', el).value.trim() : '';
    closePop();
    const ed = $('#editor');
    ed.focus({ preventScroll: true });
    sel.removeAllRanges(); sel.addRange(range);
    if (!ok || !href) return;
    if (link) { link.setAttribute('href', href); markDirty(); return; }
    if (text) exec('createLink', href);
    else exec('insertHTML', `<a href="${esc(href)}">${esc(label || href)}</a>${ZW}`);
  };
  el.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); done(true); } if (e.key === 'Escape') { e.preventDefault(); done(false); } });
  el.addEventListener('click', e => { const x = e.target.closest('[data-x]'); if (x) done(x.dataset.x === 'ok'); });
}
function followDocLink(a) {
  const d = findByTitle(a.dataset.target);
  if (!d) { toast(`资料库里没有「${a.dataset.target}」这篇笔记。`); return; }
  const section = a.dataset.section;
  openDoc(d.id).then(() => { if (section && session && session.id === d.id) locate({ section }); });
}
async function createFromLink(title) {
  const cat = session ? session.category : null;
  const prev = session && session.id;
  if (!(await confirmLeave())) return;
  const now = Date.now();
  const d = { id: db.nextId++, title: title.slice(0, TITLE_MAX), category: cat, parentId: prev || null, md: '', version: 1, createdAt: now, updatedAt: now };
  db.docs.push(d);
  persist();
  await openDoc(d.id, { edit: true });
  toast(`已新建「${d.title}」，原来的链接现在可以点击了。`);
}
function showLinkView(a) {
  closePop(); hideBubble();
  const isDoc = a.classList.contains('doc-link');
  const doc = isDoc ? findByTitle(a.dataset.target) : null;
  const el = document.createElement('div');
  el.className = 'pop linkview';
  if (isDoc && doc) el.innerHTML = `<span class="lv-text">链接到 <b>${esc(a.dataset.target)}</b>${a.dataset.section ? ` › ${esc(a.dataset.section)}` : ''}</span><button class="text-btn sm" type="button" data-x="open">${ic('open', 14)}打开</button><button class="text-btn sm" type="button" data-x="remove">移除</button>`;
  else if (isDoc) el.innerHTML = `<span class="lv-text">资料库里没有「<b>${esc(a.dataset.target)}</b>」</span><button class="text-btn sm" type="button" data-x="create">${ic('plus', 14)}新建这篇</button><button class="text-btn sm" type="button" data-x="remove">移除</button>`;
  else el.innerHTML = `<span class="lv-text">${esc(a.getAttribute('href'))}</span><button class="text-btn sm" type="button" data-x="open-url">${ic('open', 14)}打开</button><button class="text-btn sm" type="button" data-x="edit">编辑</button><button class="text-btn sm" type="button" data-x="remove">移除</button>`;
  layer.appendChild(el);
  pop = { type: 'linkview', el };
  position(el, a.getBoundingClientRect());
  el.addEventListener('mousedown', e => e.preventDefault());
  el.addEventListener('click', e => {
    const x = e.target.closest('[data-x]');
    if (!x) return;
    closePop();
    const sel = getSelection();
    switch (x.dataset.x) {
      case 'open': followDocLink(a); break;
      case 'open-url': window.open(a.href, '_blank', 'noopener'); break;
      case 'edit': openLinkEditor(a); break;
      case 'create': createFromLink(a.dataset.target); break;
      case 'remove': {
        const r = document.createRange();
        if (isDoc) { r.selectNode(a); sel.removeAllRanges(); sel.addRange(r); exec('insertText', a.dataset.label || a.dataset.target); }
        else { r.selectNodeContents(a); sel.removeAllRanges(); sel.addRange(r); exec('unlink'); }
        break;
      }
      default: break;
    }
  });
}
function selectedFigure() { return $('#editor figure.selected'); }
function selectFigure(fig) {
  $$('#editor figure.selected').forEach(f => f.classList.remove('selected'));
  if (!fig) return;
  fig.classList.add('selected');
  const r = document.createRange();
  r.selectNode(fig);
  const s = getSelection(); s.removeAllRanges(); s.addRange(r);
}
function compressImage(file) {
  return new Promise(resolve => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 1400 / img.naturalWidth);
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * scale));
      c.height = Math.max(1, Math.round(img.naturalHeight * scale));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/webp', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); const fr = new FileReader(); fr.onload = () => resolve(fr.result); fr.readAsDataURL(file); };
    img.src = url;
  });
}
async function insertImages(files) {
  const ed = $('#editor');
  if (!ed || !session || !session.editing) return;
  for (const f of files) {
    if (!IMAGE_TYPES.includes(f.type)) { toast('只支持 PNG、JPEG、GIF、WebP 图片。'); continue; }
    if (f.size > IMAGE_MAX) { toast(`「${f.name}」超过 5 MB，无法上传。`); continue; }
    const id = `up${Math.random().toString(36).slice(2)}`;
    const url = URL.createObjectURL(f);
    ensureEditorRange();
    const { next } = insertBlocks(figureHtml(url, '', { extra: ` data-up="${id}"`, uploading: true }));
    setCaret(next, 0);
    const [dataUrl] = await Promise.all([compressImage(f), sleep(800)]);
    const fig = ed.querySelector(`[data-up="${id}"]`);
    if (fig) {
      fig.querySelector('img').src = dataUrl;
      fig.classList.remove('uploading');
      fig.removeAttribute('data-up');
      markDirty();
      if (!ui.captionHint) { ui.captionHint = true; saveUi(); toast('给图片写一句说明吧：AI 只能通过说明找到这张图。'); }
    }
    URL.revokeObjectURL(url);
  }
}
const looksLikeMarkdown = t => /^(#{1,6}\s|[-*+]\s|\d+\.\s|>\s?|```|~~~|\|.*\|)/m.test(t) || /\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\s]+\)|\[\[[^\]]+\]\]|`[^`\n]+`/.test(t);
function onPaste(e) {
  const dt = e.clipboardData;
  if (!dt) return;
  const files = [...dt.files].filter(f => f.type.startsWith('image/'));
  if (files.length) { e.preventDefault(); insertImages(files); return; }
  const ctx = caretCtx();
  const text = dt.getData('text/plain');
  const block = ctx && ctx.block;
  if (block && block.closest('pre,td,th,figcaption')) { e.preventDefault(); exec('insertText', block.closest('pre') ? text : text.replace(/\s*\n\s*/g, ' ')); return; }
  const sel = getSelection();
  if (!sel.isCollapsed && /^https?:\/\/\S+$/.test(text.trim())) { e.preventDefault(); exec('createLink', text.trim()); return; }
  const html = dt.getData('text/html');
  if (html) {
    e.preventDefault();
    const t = document.createElement('template');
    t.innerHTML = html;
    const opts = { paste: true };
    const md = htmlToMd(t.content, opts);
    if (md) exec('insertHTML', mdToHtml(md));
    if (opts.dropped) toast(`网页里的 ${opts.dropped} 张图片没有一起粘贴：请先把图片保存下来，再粘贴或拖进来。`);
    return;
  }
  if (!text) return;
  e.preventDefault();
  if (looksLikeMarkdown(text)) {
    exec('insertHTML', mdToHtml(text));
    toast('已按 Markdown 转换格式。', { action: '粘贴为纯文本', onAction: () => { ensureEditorRange(); exec('undo'); exec('insertText', text); } });
    return;
  }
  if (text.includes('\n')) exec('insertHTML', text.split(/\n{2,}/).map(p => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join(''));
  else exec('insertText', text);
}

// ============================================================
// 块手柄
// ============================================================
function hideHandle() { const h = $('#handle'); if (h) h.classList.remove('show'); }
function onPaperMove(e) {
  if (!session || !session.editing || pop || isMobile()) return;
  typing = false;
  const ed = $('#editor');
  const paper = $('#paper');
  const handle = $('#handle');
  if (e.target.closest('#handle')) return;
  let block = null;
  for (const c of ed.children) { const r = c.getBoundingClientRect(); if (e.clientY >= r.top - 4 && e.clientY <= r.bottom + 4) { block = c; break; } }
  if (!block) { hideHandle(); return; }
  hoverBlock = block;
  const pr = paper.getBoundingClientRect();
  const br = block.getBoundingClientRect();
  let lh = parseFloat(getComputedStyle(block).lineHeight) || 28;
  if (/^(UL|OL|BLOCKQUOTE)$/.test(block.tagName)) lh = parseFloat(getComputedStyle(block.firstElementChild || block).lineHeight) || 28;
  const offset = /^(PRE|TABLE|FIGURE|HR)$/.test(block.tagName) ? (block.tagName === 'HR' ? -11 : 4) : (Math.min(br.height, lh) - 24) / 2;
  handle.style.top = `${br.top - pr.top + offset}px`;
  handle.classList.add('show');
}
function handleAdd() {
  const block = hoverBlock;
  if (!block || !block.isConnected) return;
  const ed = $('#editor');
  ed.focus({ preventScroll: true });
  let p;
  if (block.tagName === 'P' && isEmptyBlock(block)) p = block;
  else { p = document.createElement('p'); p.innerHTML = '<br>'; block.after(p); }
  setCaret(p, 0);
  exec('insertText', '/');
  if (pop && pop.type === 'slash') pop.fromHandle = true;
}
function handleMenu(anchor) {
  const block = hoverBlock;
  if (!block || !block.isConnected) return;
  const ed = $('#editor');
  ed.focus({ preventScroll: true });
  const atomic = /^(TABLE|FIGURE|HR)$/.test(block.tagName);
  const placeCaret = () => {
    const target = /^(UL|OL)$/.test(block.tagName) ? block.querySelector('li') : block.tagName === 'BLOCKQUOTE' ? (block.querySelector('p') || block) : block;
    if (target && target.isConnected) caretToEnd(target);
  };
  const remove = () => {
    const r = document.createRange(); r.selectNode(block);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    exec('delete');
    ensureTrailingParagraph();
  };
  const current = atomic ? '' : (placeCaret(), blockLabel(caretCtx() && caretCtx().block));
  openMenu(anchor, [
    ...(atomic ? [] : [{ type: 'label', text: '转换为' }, ...BLOCK_CHOICES.map(([key, label, icon]) => ({ label, icon: icon || 'type', checked: current === label, onClick: () => { placeCaret(); runBlock(key); } })), '-']),
    { label: '删除这一段', icon: 'trash', danger: true, onClick: remove },
  ], { keepFocus: true });
}

// ============================================================
// 编辑器事件绑定
// ============================================================
function bindEditor() {
  const ed = $('#editor');
  const title = $('#title');
  const paper = $('#paper');
  const sc = $('#scroll');
  ed.addEventListener('keydown', onEditorKeydown);
  ed.addEventListener('compositionstart', () => { composing = true; });
  ed.addEventListener('compositionend', e => { composing = false; checkTriggers(e.data); trackPop(); });
  ed.addEventListener('input', e => {
    // Chrome 插入或合并内容时会写入内联样式来"保持外观"，正文只认 Markdown 能表达的格式，统一去掉。
    $$('[style]', ed).forEach(el => el.removeAttribute('style'));
    if (!e.isComposing) checkTriggers(e.data);
    trackPop();
    ensureTrailingParagraph();
    markDirty();
    updatePlaceholder();
  });
  ed.addEventListener('paste', onPaste);
  ed.addEventListener('dragover', e => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  ed.addEventListener('drop', e => {
    const files = [...(e.dataTransfer ? e.dataTransfer.files : [])];
    if (!files.length || !session.editing) return;
    e.preventDefault();
    const r = document.caretRangeFromPoint ? document.caretRangeFromPoint(e.clientX, e.clientY) : null;
    ed.focus({ preventScroll: true });
    if (r) { const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
    insertImages(files);
  });
  ed.addEventListener('mousedown', e => { selecting = true; if (!e.target.closest('figure')) selectFigure(null); });
  ed.addEventListener('click', e => {
    const a = e.target.closest('a');
    if (a && ed.contains(a)) {
      e.preventDefault();
      if (!session.editing || e.ctrlKey || e.metaKey) {
        if (a.classList.contains('doc-link')) { if (findByTitle(a.dataset.target)) followDocLink(a); else showLinkView(a); }
        else window.open(a.href, '_blank', 'noopener');
        return;
      }
      showLinkView(a);
      return;
    }
    const img = e.target.closest('figure img, figure .missing-box');
    if (img && session.editing) selectFigure(img.closest('figure'));
  });
  ed.addEventListener('blur', () => { setTimeout(() => { if (pop && (pop.type === 'slash' || pop.type === 'picker') && !ed.contains(document.activeElement)) closePop(); updatePlaceholder(); }, 0); });

  title.addEventListener('input', () => {
    let t = title.textContent.replace(/\n/g, ' ');
    if (t.length > TITLE_MAX) { t = t.slice(0, TITLE_MAX); title.textContent = t; caretToEnd(title); toast(`标题最多 ${TITLE_MAX} 字。`); }
    if (!t.trim() && title.innerHTML) title.innerHTML = '';
    session.title = t.trim();
    renderCrumbs();
    renderTreeSoon();
    markDirty();
  });
  title.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' || (e.key === 'ArrowDown' && !e.shiftKey)) {
      e.preventDefault();
      ed.focus({ preventScroll: true });
      const first = ed.firstElementChild;
      if (first) { const r = document.createRange(); r.selectNodeContents(first); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
      updatePlaceholder();
    }
  });
  title.addEventListener('paste', e => { e.preventDefault(); exec('insertText', (e.clipboardData.getData('text/plain') || '').replace(/\s+/g, ' ').trim()); });

  paper.addEventListener('mousemove', onPaperMove);
  paper.addEventListener('mouseleave', hideHandle);
  paper.addEventListener('mousedown', e => {
    // 点击正文下方的空白：光标移到末尾
    if (session.editing && (e.target === paper) && e.clientY > ed.getBoundingClientRect().bottom) {
      e.preventDefault();
      ed.focus({ preventScroll: true });
      caretToEnd(ed.lastElementChild || ed);
      updatePlaceholder();
    }
  });
  $('#handle').addEventListener('mousedown', e => e.preventDefault());
  $('#toolbar').addEventListener('mousedown', e => { if (e.target.closest('.tb')) e.preventDefault(); });
  $('#toolbar').addEventListener('click', e => { const b = e.target.closest('.tb[data-cmd]'); if (b) runCmd(b.dataset.cmd, b); });
  sc.addEventListener('scroll', () => { syncOutline(); if (pop && pop.type !== 'link') closePop(); closeMenu(); if (bubbleEl && !bubbleEl.hidden) updateBubble(); hideHandle(); }, { passive: true });
  $('#aside').addEventListener('click', e => {
    const b = e.target.closest('[data-h]');
    if (!b) return;
    const h = headingsOf(ed)[+b.dataset.h];
    if (h) sc.scrollTo({ top: h.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - 20, behavior: 'smooth' });
  });
}

// ============================================================
// Tweaks
// ============================================================
function renderTweaks() {
  const el = $('#tweaks');
  const seg = (key, opts) => `<div class="seg" role="group">${opts.map(([v, label]) => `<button type="button" data-tw="${key}" data-v="${v}" class="${settings[key] === v ? 'on' : ''}" aria-pressed="${settings[key] === v}">${label}</button>`).join('')}</div>`;
  el.innerHTML = `<h3>Tweaks<button class="icon-btn" type="button" data-act="tw-close" aria-label="关闭 Tweaks">${ic('x', 15)}</button></h3>
    <p class="tw-intro">已定方案：先阅读后编辑、自动保存、左侧目录为"分类 + 子笔记"。下面是还可以调的细节和几种状态模拟。</p>
    <div class="tw-row"><div class="tw-label">正文宽度</div>${seg('width', [['normal', '适中'], ['wide', '宽']])}</div>
    <div class="tw-actions">
      <button class="outline sm${state.simulateConflict ? ' armed' : ''}" type="button" data-act="tw-conflict">${ic('alert', 14)}${state.simulateConflict ? '已设置：下一次保存会冲突' : '模拟：下一次保存遇到版本冲突'}</button>
      <button class="outline sm" type="button" data-act="tw-locate">${ic('chat', 14)}模拟：从对话的来源卡片打开</button>
      <button class="outline sm" type="button" data-act="tw-reset">${ic('undo', 14)}重置示例数据</button>
    </div>`;
}
function applySetting(key, v) {
  if (settings[key] === v) return;
  settings[key] = v;
  saveSettings();
  if (key === 'width') { const dv = $('.doc-view'); if (dv) dv.classList.toggle('wide', v === 'wide'); }
  renderTweaks();
}
async function resetData() {
  const choice = await dialog({ title: '重置示例数据？', body: '会清空你在原型里写的所有笔记，恢复成最初的示例。只影响这个浏览器里的原型数据。', buttons: [{ key: 'cancel', label: '取消', kind: 'outline', focus: true }, { key: 'ok', label: '重置', kind: 'danger-solid' }] });
  if (choice !== 'ok') return;
  if (session) clearTimeout(session.timer);
  session = null;
  db = seed();
  persist();
  ui.tipDismissed = false;
  saveUi();
  state.view = 'home';
  renderMain();
  toast('已恢复示例数据。');
}

// ============================================================
// 快捷键说明
// ============================================================
function showShortcuts() {
  const rows = [
    ['标题', '<kbd>/</kbd> 菜单，或 <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>1</kbd>~<kbd>3</kbd>', '<code>#</code>、<code>##</code>、<code>###</code> 加空格'],
    ['列表', '<kbd>/</kbd> 菜单或工具栏；<kbd>Tab</kbd> 缩进', '<code>-</code> 或 <code>1.</code> 加空格'],
    ['引用', '<kbd>/</kbd> 菜单、工具栏、选中后浮动工具栏', '<code>&gt;</code> 加空格（中文输入法下 <code>》</code> 也行）'],
    ['代码块', '<kbd>/</kbd> 菜单或工具栏；末尾连按两次回车退出', '<code>```</code> 后回车'],
    ['分割线', '<kbd>/</kbd> 菜单或工具栏', '<code>---</code> 后回车'],
    ['加粗 / 斜体', '<kbd>Ctrl</kbd>+<kbd>B</kbd> / <kbd>Ctrl</kbd>+<kbd>I</kbd>', '<code>**文字**</code> / <code>*文字*</code>'],
    ['删除线', '<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd>', '<code>~~文字~~</code>'],
    ['行内代码', '<kbd>Ctrl</kbd>+<kbd>E</kbd>', '<code>`代码`</code>'],
    ['链接', '<kbd>Ctrl</kbd>+<kbd>K</kbd>；选中文字后直接粘贴网址', '<code>[文字](网址)</code>'],
    ['链接到笔记', '输入 <kbd>[[</kbd>（中文输入法 <kbd>【【</kbd>）后选择', '<code>[[标题]]</code>、<code>[[标题#小节]]</code>'],
    ['图片', '粘贴、拖入，或 <kbd>/</kbd> 菜单', '—'],
    ['保存', '<kbd>Ctrl</kbd>+<kbd>S</kbd>', '—'],
    ['收起目录', '<kbd>Ctrl</kbd>+<kbd>\\</kbd>', '—'],
  ];
  dialog({
    title: '快捷键与 Markdown 写法',
    wide: true,
    html: true,
    body: `<p>不会 Markdown 也能写：用 <kbd>/</kbd> 菜单、工具栏或选中文字后的浮动工具栏。习惯 Markdown 的话，右列的写法会自动转换。</p><table class="keys"><thead><tr><th>想要</th><th>直接操作</th><th>Markdown 写法（可选）</th></tr></thead><tbody>${rows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join('')}</tbody></table>`,
    buttons: [{ key: 'ok', label: '知道了', kind: 'solid' }],
  });
}
function docMoreMenu(anchor) {
  const id = session.id;
  openMenu(anchor, [
    { label: settings.aside === 'markdown' ? '隐藏 Markdown 源码' : '查看 Markdown 源码', icon: 'markdown', onClick: () => setAside(settings.aside === 'markdown' ? 'outline' : 'markdown') },
    { label: '快捷键与 Markdown 写法', icon: 'keyboard', onClick: showShortcuts },
    { label: '导出为 .md', icon: 'download', onClick: () => exportDoc(id) },
    { label: '新建子笔记', icon: 'plus', onClick: () => newDoc({ category: session.category, parentId: id }) },
    '-',
    { label: '删除笔记', icon: 'trash', danger: true, onClick: () => deleteDoc(id) },
  ], { align: 'right' });
}

// ============================================================
// 全局事件
// ============================================================
function toggleSidebar(force) {
  ui.sidebarCollapsed = typeof force === 'boolean' ? force : !ui.sidebarCollapsed;
  saveUi();
  applySidebar();
}
function applySidebar() {
  $('#workspace').classList.toggle('side-collapsed', ui.sidebarCollapsed);
  $('#reopenSide').hidden = !ui.sidebarCollapsed;
}
function goHome() {
  leaveDocView();
  state.view = 'home';
  renderMain();
}

function bindGlobal() {
  $$('[data-proto-nav]').forEach(a => a.addEventListener('click', e => { e.preventDefault(); toast('这个原型只包含资料库页面。'); }));
  $('#sideHome').addEventListener('click', goHome);
  $('#collapseSide').addEventListener('click', () => toggleSidebar(true));
  $('#reopenSide').addEventListener('click', () => toggleSidebar(false));
  $('#newDoc').addEventListener('click', () => newDoc());
  $('#newMore').addEventListener('click', e => openMenu(e.currentTarget, [
    { label: '新建笔记', icon: 'plus', onClick: () => newDoc() },
    { label: '导入 .md 文件', icon: 'upload', onClick: () => $('#importInput').click() },
    { type: 'label', text: '导入时可以同时选中它引用的图片' },
  ], { align: 'right' }));
  $('#importInput').addEventListener('change', e => { const files = [...e.target.files]; e.target.value = ''; importFiles(files); });
  $('#imageInput').addEventListener('change', e => {
    const files = [...e.target.files];
    e.target.value = '';
    const ed = $('#editor');
    if (!ed || !files.length) return;
    ed.focus({ preventScroll: true });
    if (savedRange && ed.contains(savedRange.startContainer)) { const s = getSelection(); s.removeAllRanges(); s.addRange(savedRange); }
    insertImages(files);
  });

  const search = $('#search');
  const clear = $('#clearSearch');
  const runSearch = debounce(() => {
    state.query = search.value;
    if (state.query.trim()) { if (state.view !== 'search') state.prevView = state.view; state.view = 'search'; }
    else if (state.view === 'search') state.view = state.prevView === 'doc' && !session ? 'home' : state.prevView;
    renderMain();
  }, 250);
  search.addEventListener('input', () => { clear.hidden = !search.value; runSearch(); });
  search.addEventListener('focus', () => { if (search.value.trim() && state.view !== 'search') { state.prevView = state.view; state.view = 'search'; renderMain(); } });
  search.addEventListener('keydown', e => { if (e.key === 'Escape') { search.value = ''; clear.hidden = true; runSearch(); search.blur(); } });
  clear.addEventListener('click', () => { search.value = ''; clear.hidden = true; runSearch(); });

  $('#tree').addEventListener('click', e => {
    const row = e.target.closest('.tree-row');
    if (!row) return;
    const actEl = e.target.closest('[data-act]');
    const act = actEl && actEl.dataset.act;
    if (row.dataset.cat !== undefined) {
      const cat = row.dataset.cat;
      if (act === 'new-in-cat') { newDoc({ category: cat || null }); return; }
      if (act === 'cat-menu') { catMenu(row, cat); return; }
      if (act === 'toggle-cat') { ui.collapsed[cat] = !ui.collapsed[cat]; saveUi(); renderTree(); return; }
      openCategory(cat);
      return;
    }
    const id = +row.dataset.doc;
    if (act === 'toggle-doc') { ui.collapsedDocs[id] = !ui.collapsedDocs[id]; saveUi(); renderTree(); return; }
    if (act === 'new-child') { const d = getDoc(id); newDoc({ category: liveCategoryOf(d), parentId: id }); return; }
    if (act === 'doc-menu') { treeDocMenu(row, id); return; }
    openDoc(id);
  });
  $('#tree').addEventListener('contextmenu', e => { const row = e.target.closest('.tree-doc'); if (row) { e.preventDefault(); treeDocMenu(row, +row.dataset.doc); } });

  main.addEventListener('click', e => {
    const t = e.target.closest('[data-act],[data-open],[data-cat-open],[data-cat-new]');
    if (!t || !main.contains(t)) return;
    if (t.dataset.open) { openDoc(+t.dataset.open, t.dataset.hl ? { highlight: JSON.parse(t.dataset.hl) } : {}); return; }
    if (t.dataset.catOpen !== undefined) { openCategory(t.dataset.catOpen); return; }
    if (t.dataset.catNew !== undefined) { newDoc({ category: t.dataset.catNew || null }); return; }
    switch (t.dataset.act) {
      case 'new': newDoc(); break;
      case 'import': $('#importInput').click(); break;
      case 'home': goHome(); break;
      case 'toggle-recent': ui.recentCollapsed = !ui.recentCollapsed; saveUi(); renderHome(); break;
      case 'crumb-cat': openCategory(t.dataset.cat); break;
      case 'edit': setEditing(true); break;
      case 'done': finishEditing(); break;
      case 'aside-outline': setAside(settings.aside === 'outline' ? 'none' : 'outline'); break;
      case 'aside-md': setAside(settings.aside === 'markdown' ? 'none' : 'markdown'); break;
      case 'aside-close': setAside('none'); break;
      case 'copy-md': copyText(serialize(), '已复制 Markdown。'); break;
      case 'doc-more': docMoreMenu(t); break;
      case 'cat-chip': categoryMenu(t, session.category, setSessionCategory); break;
      case 'conflict-copy': copyText(serialize(), '已复制。加载最新版本后，可以把需要的部分粘贴回去。'); break;
      case 'conflict-reload': {
        getDoc(session.id).version++; // 模拟别处保存过的新版本
        persist();
        reloadFromStore();
        toast('已加载最新版本。');
        break;
      }
      case 'notice-close': session.notice = null; renderBanners(); clearHighlights(); break;
      case 'tip-close': ui.tipDismissed = true; saveUi(); renderBanners(); break;
      case 'back-chat': toast('原型里没有对话页：正式实现时回到原来的对话位置。'); break;
      case 'h-add': handleAdd(); break;
      case 'h-menu': handleMenu(t); break;
      default: break;
    }
  });

  $('#tweaksFab').addEventListener('click', () => { const tw = $('#tweaks'); tw.hidden = !tw.hidden; if (!tw.hidden) renderTweaks(); });
  $('#tweaks').addEventListener('click', e => {
    const seg = e.target.closest('[data-tw]');
    if (seg) { applySetting(seg.dataset.tw, seg.dataset.v); return; }
    const t = e.target.closest('[data-act]');
    if (!t) return;
    if (t.dataset.act === 'tw-close') $('#tweaks').hidden = true;
    if (t.dataset.act === 'tw-conflict') { state.simulateConflict = !state.simulateConflict; renderTweaks(); if (state.simulateConflict) toast('好了。改一个字，等它自动保存（手动保存模式下按 Ctrl+S）。'); }
    if (t.dataset.act === 'tw-locate') simulateLocate();
    if (t.dataset.act === 'tw-reset') resetData();
  });

  document.addEventListener('mousedown', e => {
    if (menuEl && !menuEl.contains(e.target)) closeMenu();
    if (pop && pop.el && !pop.el.contains(e.target) && !e.target.closest('#editor')) closePop();
    if (pop && pop.type === 'linkview' && pop.el && !pop.el.contains(e.target)) closePop();
  });
  document.addEventListener('mouseup', () => { if (selecting) { selecting = false; setTimeout(updateBubble, 0); } });
  document.addEventListener('selectionchange', () => {
    const ed = $('#editor');
    if (!ed) return;
    const sel = getSelection();
    if (sel.rangeCount && ed.contains(sel.anchorNode)) lastRange = sel.getRangeAt(0).cloneRange();
    trackPop();
    if (!selecting) updateBubble();
    updateToolbarSoon();
    updatePlaceholder();
    const fig = selectedFigure();
    if (fig && !(sel.rangeCount && sel.getRangeAt(0).intersectsNode(fig))) fig.classList.remove('selected');
  });
  document.addEventListener('keydown', e => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (session && session.editing) saveNow(); // 自动保存下按 Ctrl+S 只是立即保存，并挡住浏览器的"另存为"
      return;
    }
    if (mod && e.key === '\\') { e.preventDefault(); toggleSidebar(); return; }
    if (e.key === 'Escape') { if (menuEl) closeMenu(); else if (pop && pop.type === 'linkview') closePop(); else if (!$('#tweaks').hidden && !e.target.closest('#editor')) $('#tweaks').hidden = true; }
  });
  window.addEventListener('resize', () => { closeMenu(); closePop(); hideBubble(); });
  window.addEventListener('beforeunload', e => {
    if (!session || (!session.dirty && !session.saving)) return;
    // 正式实现用 fetch keepalive 发出最后一次保存；原型直接写本地存储。只有冲突时才拦住关闭。
    if (!session.conflict) { flushSync(); return; }
    e.preventDefault();
    e.returnValue = '';
  });
}

function init() {
  try { document.execCommand('defaultParagraphSeparator', false, 'p'); document.execCommand('styleWithCSS', false, false); } catch { /* 旧浏览器不支持时用默认行为 */ }
  if (!localStorage.getItem(STORE_KEY)) persist();
  if (isMobile()) ui.sidebarCollapsed = true;
  applySidebar();
  bindGlobal();
  renderTweaks();
  renderMain(); // 从资料库首页进入
}

init();
})();
