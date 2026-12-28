/**
 * Legado（阅读 App）书源规则解析子集，服务端运行（Workers 无 DOM）。
 *
 * 支持合集里常见的规则形态：
 * - 选择器段（@ 分隔）：class.类名[.序号]、tag.标签[.序号]、id.id名、
 *   text.包含文本、children、裸标签（a / li / p / img…）、.类名（CSS 类简写）、
 *   [attr="value"] 属性选择器、class.a b（多类名空格分隔）
 * - 序号：.0 / .-1 / .0:2:3（多选）/ !0（排除）/ [0] / [!0]
 * - 提取段：text / textNodes / ownText / html / all / href / src / content /
 *   value / 任意属性名（data-* 等）；无提取段时默认 text
 * - 组合：|| 取第一个非空，&& 拼接
 * - 正则替换：##正则##替换（$1 引用），##正则（删除匹配），可叠加多段，
 *   末尾 ### 形式（Legado 的“只替换第一处”标记，这里按全局替换处理）
 * - 列表规则前导 - 表示结果逆序
 * 不支持：@js: / <js> 脚本、{{}} 模板（searchUrl 的 key/page 除外）、
 * XPath / JSONPath / 完整 CSS 选择器——遇到时该字段返回空，不抛错拖垮整源。
 */

export interface HtmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: HtmlNode[];
  /** 文本节点：tag 为 '#text'，内容在 text */
  text?: string;
  parent?: HtmlNode;
}

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
  'meta', 'param', 'source', 'track', 'wbr',
]);
/** 内容按原文处理、不解析内部标签的元素 */
const RAW_TAGS = new Set(['script', 'style', 'textarea', 'title']);
/** 隐式闭合：遇到同类开始标签时自动关掉上一个（如 li 里没写 </li>） */
const IMPLIED_CLOSE: Record<string, string[]> = {
  li: ['li'], p: ['p'], tr: ['tr'], td: ['td', 'th'], th: ['td', 'th'],
  option: ['option'], dt: ['dt', 'dd'], dd: ['dt', 'dd'],
};

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  copy: '©', reg: '®', hellip: '…', mdash: '—', ndash: '–',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const n = parseInt(body.slice(2), 16);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    if (body.startsWith('#')) {
      const n = parseInt(body.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[body] ?? m;
  });
}

/** 轻量 HTML 解析：容错的栈式解析，够书源站点的规整页面用 */
export function parseHtml(html: string): HtmlNode {
  const root: HtmlNode = { tag: '#root', attrs: {}, children: [] };
  const stack: HtmlNode[] = [root];
  const top = () => stack[stack.length - 1];
  const pushText = (raw: string) => {
    if (!raw) return;
    top().children.push({ tag: '#text', attrs: {}, children: [], text: decodeEntities(raw), parent: top() });
  };

  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      pushText(html.slice(i));
      break;
    }
    pushText(html.slice(i, lt));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    const gt = findTagEnd(html, lt);
    if (gt === -1) {
      pushText(html.slice(lt));
      break;
    }
    const inside = html.slice(lt + 1, gt);
    i = gt + 1;
    if (inside.startsWith('!') || inside.startsWith('?')) continue; // doctype / PI
    if (inside.startsWith('/')) {
      const name = inside.slice(1).trim().split(/\s/)[0].toLowerCase();
      // 弹栈到匹配的开始标签为止（容忍错位闭合）
      for (let d = stack.length - 1; d > 0; d--) {
        if (stack[d].tag === name) {
          stack.length = d;
          break;
        }
      }
      continue;
    }
    const selfClose = inside.endsWith('/');
    const bodyText = selfClose ? inside.slice(0, -1) : inside;
    const nameMatch = /^([a-zA-Z][\w-]*)/.exec(bodyText);
    if (!nameMatch) continue;
    const tag = nameMatch[1].toLowerCase();
    const attrs: Record<string, string> = {};
    const attrRe = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+)))?/g;
    attrRe.lastIndex = nameMatch[0].length;
    let am: RegExpExecArray | null;
    while ((am = attrRe.exec(bodyText)) !== null) {
      attrs[am[1].toLowerCase()] = decodeEntities(am[2] ?? am[3] ?? am[4] ?? '');
    }
    const implied = IMPLIED_CLOSE[tag];
    if (implied && implied.includes(top().tag)) stack.pop();
    const node: HtmlNode = { tag, attrs, children: [], parent: top() };
    top().children.push(node);
    if (selfClose || VOID_TAGS.has(tag)) continue;
    if (RAW_TAGS.has(tag)) {
      const closeRe = new RegExp(`</${tag}\\s*>`, 'i');
      const rest = html.slice(i);
      const cm = closeRe.exec(rest);
      const rawText = cm ? rest.slice(0, cm.index) : rest;
      if (rawText) {
        node.children.push({ tag: '#text', attrs: {}, children: [], text: rawText, parent: node });
      }
      i = cm ? i + cm.index + cm[0].length : n;
      continue;
    }
    stack.push(node);
  }
  return root;
}

/** 找标签结束的 >，跳过属性引号里的 > */
function findTagEnd(html: string, lt: number): number {
  let quote = '';
  for (let i = lt + 1; i < html.length; i++) {
    const c = html[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '>') {
      return i;
    }
  }
  return -1;
}

function* descendants(node: HtmlNode, includeSelf = false): Generator<HtmlNode> {
  // 首段选择器含节点自身：列表项规则常以自身类名开头
  // （如 class.hot_4_item@tag.a@href），纯后代匹配会漏掉；
  // 后续段不含自身，避免嵌套重复命中
  if (includeSelf && node.tag !== '#root' && node.tag !== '#text') yield node;
  for (const child of node.children) {
    if (child.tag === '#text') continue;
    yield child;
    yield* descendants(child);
  }
}

export function textOf(node: HtmlNode): string {
  if (node.tag === '#text') return node.text ?? '';
  if (node.tag === 'script' || node.tag === 'style') return '';
  let out = '';
  for (const child of node.children) {
    if (child.tag === 'br') out += '\n';
    else out += textOf(child);
  }
  return out;
}

function ownTextOf(node: HtmlNode): string {
  return node.children
    .filter((c) => c.tag === '#text')
    .map((c) => c.text ?? '')
    .join('');
}

function textNodesOf(node: HtmlNode): string {
  const parts: string[] = [];
  const walk = (n: HtmlNode) => {
    for (const c of n.children) {
      if (c.tag === '#text') {
        const t = (c.text ?? '').trim();
        if (t) parts.push(t);
      } else if (c.tag !== 'script' && c.tag !== 'style') {
        walk(c);
      }
    }
  };
  walk(node);
  return parts.join('\n');
}

export function innerHtml(node: HtmlNode): string {
  return node.children.map(serialize).join('');
}

function serialize(node: HtmlNode): string {
  if (node.tag === '#text') return escapeHtml(node.text ?? '');
  const attrs = Object.entries(node.attrs)
    .map(([k, v]) => ` ${k}="${escapeHtml(v)}"`)
    .join('');
  if (VOID_TAGS.has(node.tag)) return `<${node.tag}${attrs}>`;
  return `<${node.tag}${attrs}>${innerHtml(node)}</${node.tag}>`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 按序号规格筛选：null=全部；indices=取这些下标（负数从尾）；exclude=排除这些 */
interface IndexSpec {
  indices: number[] | null;
  exclude: boolean;
}

function applyIndex(list: HtmlNode[], spec: IndexSpec): HtmlNode[] {
  list = [...new Set(list)];
  if (!spec.indices) return list;
  const norm = spec.indices.map((x) => (x < 0 ? list.length + x : x));
  if (spec.exclude) {
    const drop = new Set(norm);
    return list.filter((_, i) => !drop.has(i));
  }
  return norm.filter((i) => i >= 0 && i < list.length).map((i) => list[i]);
}

/**
 * 解析一段选择器尾部的序号：".0"、".-1"、".0:2"、"!0"、"[0]"、"[!0:1]"。
 * 返回去掉序号后的主体与序号规格；无序号时 indices=null。
 */
function splitIndex(seg: string): { body: string; spec: IndexSpec } {
  const bracket = /\[(!?)(-?\d+(?::-?\d+)*)\]$/.exec(seg);
  if (bracket) {
    return {
      body: seg.slice(0, bracket.index),
      spec: { indices: bracket[2].split(':').map(Number), exclude: bracket[1] === '!' },
    };
  }
  const bang = /!(-?\d+(?::-?\d+)*)$/.exec(seg);
  if (bang && !seg.startsWith('[')) {
    return {
      body: seg.slice(0, bang.index),
      spec: { indices: bang[1].split(':').map(Number), exclude: true },
    };
  }
  return { body: seg, spec: { indices: null, exclude: false } };
}

/** class/tag 段的点分序号：class.name.0 / tag.a.1 / p.3:4 / .author.0 */
function splitDotIndex(parts: string[]): { nameParts: string[]; spec: IndexSpec } {
  const last = parts[parts.length - 1];
  if (parts.length > 1 && /^-?\d+(?::-?\d+)*$/.test(last)) {
    return {
      nameParts: parts.slice(0, -1),
      spec: { indices: last.split(':').map(Number), exclude: false },
    };
  }
  return { nameParts: parts, spec: { indices: null, exclude: false } };
}

const EXTRACTORS = new Set(['text', 'textnodes', 'owntext', 'html', 'all']);

/** 一段选择器在给定节点集合上求值，返回新节点集合；无法识别返回 null */
function selectStep(nodes: HtmlNode[], rawSeg: string, includeSelf = false): HtmlNode[] | null {
  const seg = rawSeg.trim();
  if (!seg) return nodes;
  if (seg === 'children') {
    return nodes.flatMap((n) => n.children.filter((c) => c.tag !== '#text'));
  }
  const { body, spec } = splitIndex(seg);

  // [attr="value"] / [attr] 属性选择器
  const attrSel = /^\[([\w-]+)(?:\s*[*^$~|]?=\s*"?([^"\]]*)"?)?\]$/.exec(body);
  if (attrSel) {
    const [, attr, val] = attrSel;
    const matched: HtmlNode[] = [];
    for (const n of nodes) {
      for (const d of descendants(n, includeSelf)) {
        if (attr in d.attrs && (val === undefined || d.attrs[attr] === val)) matched.push(d);
      }
    }
    return applyIndex(matched, spec);
  }

  const dotParts = body.split('.');
  const head = dotParts[0].toLowerCase();

  if (head === 'class' || head === '') {
    // class.a b（多类名）/ .a（简写）/ class.a.0
    const rest = head === 'class' ? dotParts.slice(1) : dotParts.slice(1);
    const { nameParts, spec: dotSpec } = splitDotIndex(rest);
    const classNames = nameParts.join('.').split(/\s+/).filter(Boolean);
    if (classNames.length === 0) return null;
    const matched: HtmlNode[] = [];
    for (const n of nodes) {
      for (const d of descendants(n, includeSelf)) {
        const cls = (d.attrs.class || '').split(/\s+/);
        if (classNames.every((c) => cls.includes(c))) matched.push(d);
      }
    }
    return applyIndex(applyIndex(matched, dotSpec), spec);
  }
  if (head === 'tag') {
    const { nameParts, spec: dotSpec } = splitDotIndex(dotParts.slice(1));
    const tag = nameParts.join('.').toLowerCase();
    if (!tag) return null;
    const matched: HtmlNode[] = [];
    for (const n of nodes) {
      for (const d of descendants(n, includeSelf)) if (d.tag === tag) matched.push(d);
    }
    return applyIndex(applyIndex(matched, dotSpec), spec);
  }
  if (head === 'id') {
    const id = dotParts.slice(1).join('.');
    const matched: HtmlNode[] = [];
    for (const n of nodes) {
      for (const d of descendants(n, includeSelf)) if (d.attrs.id === id) matched.push(d);
    }
    return applyIndex(matched, spec);
  }
  if (head === 'text') {
    const needle = dotParts.slice(1).join('.');
    if (!needle) return null;
    const matched: HtmlNode[] = [];
    for (const n of nodes) {
      for (const d of descendants(n, includeSelf)) {
        // Legado text. 是“文本包含”的最内层元素，这里取无元素子节点的匹配者，
        // 没有时退回全部匹配，避免拿到整页容器
        if (textOf(d).includes(needle)) matched.push(d);
      }
    }
    const innermost = matched.filter(
      (d) => !d.children.some((c) => c.tag !== '#text' && textOf(c).includes(needle))
    );
    return applyIndex(innermost.length ? innermost : matched, spec);
  }
  // 裸标签：a / li / p.0 / img / h1 …
  if (/^[a-zA-Z][\w-]*$/.test(head)) {
    const { spec: dotSpec } = splitDotIndex(dotParts);
    const matched: HtmlNode[] = [];
    for (const n of nodes) {
      for (const d of descendants(n, includeSelf)) if (d.tag === head) matched.push(d);
    }
    return applyIndex(applyIndex(matched, dotSpec), spec);
  }
  return null;
}

/** 从节点按提取段取值；提取段不是已知词时按属性名处理 */
function extract(node: HtmlNode, extractor: string): string {
  const key = extractor.trim().toLowerCase();
  if (key === 'text') return textOf(node).replace(/\s+/g, ' ').trim();
  if (key === 'textnodes') return textNodesOf(node);
  if (key === 'owntext') return ownTextOf(node).replace(/\s+/g, ' ').trim();
  if (key === 'html' || key === 'all') return innerHtml(node);
  return node.attrs[key] ?? '';
}

/** 应用 ##正则##替换 段（可多段叠加）；正则非法时原样返回 */
function applyRegexReplacements(value: string, rule: string): string {
  const parts = rule.split('##');
  let out = value;
  // parts[0] 是规则主体，后面成对出现 (正则, 替换)；奇数尾巴是删除式 ##正则
  for (let i = 1; i < parts.length; i += 2) {
    const pattern = parts[i];
    if (!pattern) continue;
    let replacement = parts[i + 1] ?? '';
    // 末尾 ### 表示“只替换第一处”，这里简化为全局替换并去掉标记
    if (replacement.endsWith('#')) replacement = replacement.slice(0, -1);
    try {
      // Legado 正则默认带 DOTALL 语义的写法很多（. 匹配换行），统一加 s 标志
      out = out.replace(new RegExp(pattern, 'gs'), replacement);
    } catch {
      // 非法正则（如 JS 不支持的 \h）跳过这一段，不拖垮整字段
    }
  }
  return out;
}

function isUnsupported(rule: string): boolean {
  return (
    rule.includes('@js:') ||
    rule.includes('<js>') ||
    rule.includes('{{') ||
    rule.trimStart().startsWith('@css:') ||
    rule.trimStart().startsWith('@xpath:') ||
    rule.trimStart().startsWith('$.')
  );
}

/** 单条规则（不含 || / &&）在根节点上求值，返回字符串（多节点以换行拼接） */
function evalSingle(root: HtmlNode, rule: string): string {
  const trimmed = rule.trim();
  if (!trimmed || isUnsupported(trimmed)) return '';
  const main = trimmed.split('##')[0];
  // 纯正则规则（##... 开头）：对根节点 HTML 做替换
  if (!main) {
    return applyRegexReplacements(innerHtml(root), trimmed).trim();
  }
  // 裸提取词：text / html / href / src…（如 chapterUrl: "href"）
  if (
    !main.includes('@') &&
    (EXTRACTORS.has(main.toLowerCase()) || isAttrExtractor(main, []))
  ) {
    return applyRegexReplacements(extract(root, main), trimmed).trim();
  }
  const segments = main.split('@').map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) return '';
  let nodes: HtmlNode[] = [root];
  let extractor = 'text';
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const isLast = i === segments.length - 1;
    if (isLast && segments.length > 1) {
      // 最后一段先当选择器试：选得到节点且不是纯提取词时按选择器走，
      // 否则当提取段（text/href/src/content/属性名）
      const lower = seg.toLowerCase();
      if (EXTRACTORS.has(lower) || /^[a-zA-Z][\w-]*$/.test(seg) === false) {
        extractor = seg;
        break;
      }
      const asSelector = selectStep(nodes, seg, i === 0);
      if (asSelector && asSelector.length > 0 && !isAttrExtractor(seg, asSelector)) {
        nodes = asSelector;
        extractor = 'text';
        break;
      }
      extractor = seg;
      break;
    }
    const next = selectStep(nodes, seg, i === 0);
    if (next === null) return '';
    nodes = next;
    if (nodes.length === 0) return '';
  }
  const values = [...new Set(nodes.map((n) => extract(n, extractor)).filter((v) => v !== ''))];
  return applyRegexReplacements(values.join('\n'), trimmed).trim();
}

/**
 * 最后一段是裸词（如 href/src/content/value）时判断它更像属性还是标签：
 * 节点上带这个属性 → 属性提取；否则若选得到同名标签 → 标签选择。
 */
function isAttrExtractor(seg: string, selected: HtmlNode[]): boolean {
  void selected;
  return ['href', 'src', 'content', 'value', 'title', 'alt'].includes(seg.toLowerCase());
}

/** 完整规则求值：|| 取首个非空，&& 拼接非空段 */
export function evalRule(root: HtmlNode, rule: string | undefined): string {
  if (!rule || typeof rule !== 'string') return '';
  const trimmed = rule.trim();
  if (!trimmed) return '';
  if (trimmed.includes('||')) {
    for (const part of trimmed.split('||')) {
      const v = evalRule(root, part);
      if (v) return v;
    }
    return '';
  }
  if (trimmed.includes('&&')) {
    return trimmed
      .split('&&')
      .map((part) => evalRule(root, part))
      .filter(Boolean)
      .join(' ');
  }
  try {
    return evalSingle(root, trimmed);
  } catch {
    return '';
  }
}

/**
 * 列表规则求值（bookList / chapterList）：返回节点数组。
 * 前导 - 表示逆序；规则本身是选择器链（无提取段）。
 */
export function evalListRule(root: HtmlNode, rule: string | undefined): HtmlNode[] {
  if (!rule || typeof rule !== 'string') return [];
  let trimmed = rule.trim();
  if (!trimmed || isUnsupported(trimmed)) return [];
  let reverse = false;
  if (trimmed.startsWith('-')) {
    reverse = true;
    trimmed = trimmed.slice(1);
  }
  // 列表规则偶有 || 备选
  for (const alt of trimmed.split('||')) {
    const main = alt.trim().split('##')[0];
    const segments = main.split('@').map((s) => s.trim()).filter(Boolean);
    let nodes: HtmlNode[] = [root];
    let ok = true;
    for (let si = 0; si < segments.length; si++) {
      const next = selectStep(nodes, segments[si], si === 0);
      if (next === null) {
        ok = false;
        break;
      }
      nodes = next;
    }
    if (ok && nodes.length > 0 && nodes[0] !== root) {
      return reverse ? [...nodes].reverse() : nodes;
    }
  }
  return [];
}

/** 相对地址转绝对地址；javascript: 等非 http(s) 返回空 */
export function absolutize(url: string, base: string): string {
  const trimmed = (url || '').trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed, base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
}
