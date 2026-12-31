/**
 * m3u8 处理：代理路径重写与广告分片过滤
 *
 * 鉴权说明：重构后代理走同源 httpOnly cookie 鉴权，
 * hls.js 拉取重写后的分片时浏览器自动携带 cookie，无需再往 URL 上拼接 token，
 * 从根本上修复旧版「重写分片丢失鉴权参数导致 401」的问题。
 */

/** 点播代理地址（查询串形式，路径形式会被 EdgeOne 等网关的 URL 归一化破坏，见 proxy-handlers.ts） */
export const PROXY_BASE = '/api/proxy?url=';
/** 直播流代理地址（查询串形式） */
export const LIVE_STREAM_BASE = '/api/live/stream?url=';

/** URI 已是本站代理地址（新旧两种形式：/api/proxy/…、/api/proxy?url=…、/api/live/stream/…、/api/live/stream?url=…）时不再二次改写 */
export function isProxiedUri(uri: string): boolean {
  return uri.startsWith('/api/proxy') || uri.startsWith('/api/live/stream');
}

/**
 * 文档基址：把本站根相对地址锚成绝对地址时使用。
 * 代理形态的地址形如 `/api/proxy?url=…`（见 PROXY_BASE），而
 * `new URL(相对串, 相对基址)` 必然抛错、只能原样返回，于是同一个分片在
 * 预取侧与播放器侧会是两个不同的字符串。SSR 下没有 document，返回
 * undefined，由调用方按「无法锚定」降级处理。
 */
export function documentBaseURI(): string | undefined {
  return typeof document === 'undefined' ? undefined : document.baseURI;
}

export function makeAbsolute(url: string, base: string | undefined): string {
  try {
    return new URL(url, base).href;
  } catch {
    return url;
  }
}

/** 通过 URI 属性引用资源的标签：key/map，以及主播放列表里的备用音轨/字幕（EXT-X-MEDIA）和 I 帧播放列表 */
const URI_ATTR_TAGS = ['#EXT-X-KEY', '#EXT-X-MAP', '#EXT-X-MEDIA:', '#EXT-X-I-FRAME-STREAM-INF', '#EXT-X-SESSION-KEY'];

/**
 * 清理主播放列表里值为空的 RESOLUTION 属性（杏吧部分条目实测
 * `#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=1500000,RESOLUTION=`）。
 * 空值不符合 HLS 属性语法，严格解析器可能整表拒绝；删掉该属性不影响选档。
 */
export function sanitizeM3u8(content: string): string {
  // 空值属性（RESOLUTION= / BANDWIDTH= / CODECS="" 等）不符合 HLS 属性语法，
  // 严格解析器可能整表拒绝；逐行只处理标签行，删掉空属性不影响选档/播放。
  return content
    .split('\n')
    .map((line) => {
      if (!line.startsWith('#EXT-X-STREAM-INF') && !line.startsWith('#EXT-X-I-FRAME-STREAM-INF')) {
        return line;
      }
      return line
        .replace(/,([A-Z0-9-]+)=(?=,|$)/g, '')
        .replace(/,([A-Z0-9-]+)=""(?=,|$)/g, '')
        .replace(/^#EXT-X-(I-FRAME-)?STREAM-INF:([A-Z0-9-]+)=,/g, '#EXT-X-$1STREAM-INF:')
        .replace(/^#EXT-X-(I-FRAME-)?STREAM-INF:([A-Z0-9-]+)=""(?=,|$)/g, '#EXT-X-$1STREAM-INF:');
    })
    .join('\n');
}

/** 将 m3u8 中的地址改写为经过本站代理的地址（分片/key/map 同样改写）。
 *  prefix 可指定代理地址基座（直播流走 /api/live/stream?url=，点播默认 /api/proxy?url=） */
export function rewriteM3u8(
  content: string,
  baseUrl: string,
  depth = 0,
  prefix: string = PROXY_BASE
): string {
  if (depth > 5) return content;
  const lines = sanitizeM3u8(content).split('\n');
  const out = lines.map((line) => {
    if (URI_ATTR_TAGS.some((tag) => line.startsWith(tag))) {
      return line.replace(/(URI=")([^"]+)(")/g, (m, p1: string, uri: string, p2: string) => {
        if (isProxiedUri(uri)) return m;
        return p1 + prefix + encodeURIComponent(makeAbsolute(uri, baseUrl)) + p2;
      });
    }
    if (line.startsWith('#') || line.trim() === '') return line;
    if (isProxiedUri(line)) return line;
    return prefix + encodeURIComponent(makeAbsolute(line, baseUrl));
  });
  return out.join('\n');
}

/**
 * 片头广告段判定上限。dytt 等采集站把固定一支广告（约 15-60s，10 片左右）
 * 作为首个 DISCONTINUITY 段混入所有视频；正片分段（每段 20-40s）与其结构相同，
 * 只能靠「位于片头 + 短小 + 之后仍有分段」这三个特征保守区分，超限即不动。
 */
const LEAD_AD_MAX_SECONDS = 90;
const LEAD_AD_MAX_SEGMENTS = 20;

/**
 * 剔除 m3u8 片头插入的广告段（整段移除分片，而不是像旧实现那样删除
 * #EXT-X-DISCONTINUITY 标记——实测 dytt 源每段 PTS 基准独立跳变，删标记会让
 * hls.js 把整条流当连续时间轴，视频丢帧、音频错位，出现「只闻广告声不见其画面」）。
 *
 * 保守判定（全部满足才剔除）：
 * 0. 多分组封装下片头组与其余组同构时跳过（分组多且片头组大小≈其余组中位数 ⇒ 封装边界，以免误杀）；
 * 1. 首个分片之前存在 DISCONTINUITY（存在「片头插入段」结构）；
 * 2. 该段以下一个 DISCONTINUITY 结束，且其后仍有分段（否则无法与正片区分）；
 * 3. 段时长 ≤ 90s 且分片数 ≤ 20。
 *
 * 段内的 EXT-X-KEY / EXT-X-MAP 保留：若正片复用该解密/初始化配置，误删会导致
 * 无法解密；多声明一个 KEY 无副作用。剔除后新开头的 DISCONTINUITY（首分片之前
 * 没有「前文」）一并清掉。
 */
export function stripLeadAdGroup(m3u8Content: string): string {
  if (!m3u8Content) return '';
  const lines = m3u8Content.split('\n');
  const isDisc = (l: string) => l.trim() === '#EXT-X-DISCONTINUITY';
  const isSegment = (l: string) => {
    const t = l.trim();
    return t !== '' && !t.startsWith('#');
  };

  // 多分组封装（采集站把流按固定块切分、每个衔接处都打 DISCONTINUITY）不是广告。
  // 实测两类源均在片头误删过正片：rycjapi 每组 5 片（间隙完全均匀），
  // dytt 每组多为 5 片但偶有 10/15/20 片长组（间隙不均匀，均匀性判据失灵）。
  // 两者的共性是：片头组与其余分组同构（大小一致），任何启发式都无法区分——
  // 这种情况下跳过片头剔除。仅当片头组大小明显异于其余组的中位数（疑似真插入段）才继续。
  const discIdx: number[] = [];
  for (let i = 0; i < lines.length; i++) if (isDisc(lines[i])) discIdx.push(i);
  if (discIdx.length >= 4) {
    const groupSize = (from: number, to: number) => {
      let seg = 0;
      for (let k = from; k < to; k++) if (isSegment(lines[k])) seg += 1;
      return seg;
    };
    const leadSize = groupSize(discIdx[0] + 1, discIdx[1]);
    const others: number[] = [];
    for (let g = 1; g < discIdx.length; g++) {
      others.push(groupSize(discIdx[g] + 1, g + 1 < discIdx.length ? discIdx[g + 1] : lines.length));
    }
    const sorted = [...others].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    // 与中位数偏差在阈值内视为同构（阈值下限 3 片，避免小分组时过度敏感）
    const typical = Math.abs(leadSize - median) <= Math.max(3, median * 0.5);
    if (typical) return m3u8Content; // 片头组与其余组无异 ⇒ 封装边界，跳过片头剔除
  }

  const firstDisc = discIdx[0];
  if (firstDisc === undefined) return m3u8Content;
  if (lines.slice(0, firstDisc).some(isSegment)) return m3u8Content;

  const nextDisc = discIdx.slice(1).find((i) => i > firstDisc);
  if (nextDisc === undefined) return m3u8Content;

  let seconds = 0;
  let count = 0;
  for (let i = firstDisc + 1; i < nextDisc; i++) {
    const m = lines[i].trim().match(/^#EXTINF:([\d.]+)/);
    if (m) seconds += parseFloat(m[1]) || 0;
    else if (isSegment(lines[i])) count += 1;
  }
  if (count === 0 || count > LEAD_AD_MAX_SEGMENTS) return m3u8Content;
  if (seconds <= 0 || seconds > LEAD_AD_MAX_SECONDS) return m3u8Content;

  const kept = lines.filter((l, i) => {
    if (i < firstDisc || i >= nextDisc) return true;
    const t = l.trim();
    return t.startsWith('#EXT-X-KEY') || t.startsWith('#EXT-X-MAP');
  });
  const out: string[] = [];
  let seenSegment = false;
  for (const l of kept) {
    if (!seenSegment && isDisc(l)) continue;
    if (isSegment(l)) seenSegment = true;
    out.push(l);
  }
  return out.join('\n');
}

/**
 * 广告分片 URL 特征。暴风等采集云把中插广告放在明显的路径里
 * （实测：`/video/adjump/time/….ts`，"adjump" = ad jump），与正片分片
 * 的命名完全不同——这是比时长/位置可靠得多的识别信号。
 */
const AD_URL_PATTERN = /adjump|advert|\/ads?\//i;

function looksLikeAdUrl(line: string): boolean {
  return AD_URL_PATTERN.test(line.trim());
}

/**
 * 按 URL 特征剔除任意位置的广告段（片头/中插/片尾均覆盖）。
 * 保守判定：段内**全部分片**都命中广告 URL 特征才整段剔除——只要混入一个
 * 正片分片就放过，避免按时长猜测带来的误伤（正常分段与中插广告时长重叠）；
 * 且删后必须仍有分片保留（整表都在 /ad/ 目录时不动）。
 * 片头组（首个 DISCONTINUITY 之前）同样覆盖：小鸡仔资源实测片头 11 片/20s
 * 广告在 /mov/AD/ 目录、正片仅占 69% 未达异目录规则 70% 门槛而漏删。
 * 段内 EXT-X-KEY / EXT-X-MAP 与播放列表头保留，与其他规则同理。
 */
function stripMarkedAdGroups(m3u8Content: string): string {
  if (!m3u8Content) return '';
  const lines = m3u8Content.split('\n');
  const isDisc = (l: string) => l.trim() === '#EXT-X-DISCONTINUITY';
  const isSegment = (l: string) => {
    const t = l.trim();
    return t !== '' && !t.startsWith('#');
  };

  const groups = scanGroups(lines, isDisc, isSegment);
  const totalSegs = groups.reduce((n, g) => n + g.count, 0);
  const drop = new Array<boolean>(lines.length).fill(false);
  let droppedSegs = 0;
  for (const g of groups) {
    if (g.count === 0) continue;
    let allAd = true;
    for (let i = g.start; i < g.end; i++) {
      if (isSegment(lines[i]) && !looksLikeAdUrl(lines[i])) {
        allAd = false;
        break;
      }
    }
    if (!allAd) continue;
    if (totalSegs - droppedSegs - g.count <= 0) continue;
    droppedSegs += g.count;
    if (g.discLine >= 0) drop[g.discLine] = true;
    for (let i = g.start; i < g.end; i++) {
      const t = lines[i].trim();
      if (t.startsWith('#EXT-X-KEY') || t.startsWith('#EXT-X-MAP') || t === '#EXT-X-ENDLIST') continue;
      if (
        g.discLine < 0 &&
        (t === '#EXTM3U' ||
          t.startsWith('#EXT-X-VERSION') ||
          t.startsWith('#EXT-X-TARGETDURATION') ||
          t.startsWith('#EXT-X-PLAYLIST-TYPE') ||
          t.startsWith('#EXT-X-MEDIA-SEQUENCE') ||
          t.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE') ||
          t.startsWith('#EXT-X-INDEPENDENT-SEGMENTS') ||
          t.startsWith('#EXT-X-START'))
      ) {
        continue;
      }
      drop[i] = true;
    }
  }
  if (!drop.some(Boolean)) return m3u8Content;
  return lines.filter((_, idx) => !drop[idx]).join('\n');
}

/**
 * 中插广告段的时长判定阈值。dytt 式源（正片段本身就 15~40s 交替）绝不能
 * 触发本规则，因此除了「段超短」还要求「前后邻段都足够长」——两长夹一短
 * 才视为插入广告（实测 phimgood 源：298s/1198s/2163s/1737s/588s 长正片段
 * 之间夹 4 个 15~19s 广告段）。
 */
const INTERSTITIAL_MAX_SECONDS = 30;
const INTERSTITIAL_NEIGHBOR_MIN_SECONDS = 120;

interface AdGroupScan {
  /** 组内容行区间 [start, end)，不含组前的 DISCONTINUITY 行 */
  start: number;
  end: number;
  /** 组前 DISCONTINUITY 行下标（首组为 -1） */
  discLine: number;
  seconds: number;
  count: number;
}

/** 按 DISCONTINUITY 把播放列表切成组：组 k（k≥1）前的边界行是 discIdx[k-1] */
function scanGroups(lines: string[], isDisc: (l: string) => boolean, isSegment: (l: string) => boolean): AdGroupScan[] {
  const discIdx: number[] = [];
  for (let i = 0; i < lines.length; i++) if (isDisc(lines[i])) discIdx.push(i);

  const groups: AdGroupScan[] = [];
  const bounds = [0, ...discIdx, lines.length];
  for (let k = 0; k < bounds.length - 1; k++) {
    // 组 0 从文件头开始；组 k（k≥1）跳过作为边界的 DISCONTINUITY 行
    const start = k === 0 ? 0 : bounds[k] + 1;
    const end = bounds[k + 1];
    let seconds = 0;
    let count = 0;
    for (let i = start; i < end; i++) {
      const m = lines[i].trim().match(/^#EXTINF:([\d.]+)/);
      if (m) seconds += parseFloat(m[1]) || 0;
      else if (isSegment(lines[i])) count += 1;
    }
    groups.push({ start, end, discLine: k === 0 ? -1 : bounds[k], seconds, count });
  }
  return groups;
}

/**
 * 剔除「长正片段之间的超短插入段」（URL 无特征的纯时长型中插广告）。
 * 判定：段时长 ≤ 30s，且前后邻段时长都 ≥ 120s。基于原始分组一次性评估，
 * 不级联；dytt 式「全片都是短段」的源因邻段不满足长段条件而完全不触发。
 * 首组交由片头启发式处理，本函数只看 k ≥ 1 的组。
 */
function stripInterstitialAdGroups(m3u8Content: string): string {
  if (!m3u8Content) return '';
  const lines = m3u8Content.split('\n');
  const isDisc = (l: string) => l.trim() === '#EXT-X-DISCONTINUITY';
  const isSegment = (l: string) => {
    const t = l.trim();
    return t !== '' && !t.startsWith('#');
  };

  const groups = scanGroups(lines, isDisc, isSegment);
  const drop = new Array<boolean>(lines.length).fill(false);
  for (let k = 1; k < groups.length; k++) {
    const g = groups[k];
    const prev = groups[k - 1];
    const next = groups[k + 1];
    if (g.count === 0 || g.discLine < 0) continue;
    if (g.seconds <= 0 || g.seconds > INTERSTITIAL_MAX_SECONDS) continue;
    if (!prev || prev.seconds < INTERSTITIAL_NEIGHBOR_MIN_SECONDS) continue;
    if (!next || next.seconds < INTERSTITIAL_NEIGHBOR_MIN_SECONDS) continue;
    drop[g.discLine] = true;
    for (let i = g.start; i < g.end; i++) {
      const t = lines[i].trim();
      if (t.startsWith('#EXT-X-KEY') || t.startsWith('#EXT-X-MAP') || t === '#EXT-X-ENDLIST') continue;
      drop[i] = true;
    }
  }
  if (!drop.some(Boolean)) return m3u8Content;
  return lines.filter((_, idx) => !drop[idx]).join('\n');
}

/**
 * 剔除「机械分组里重复出现的短模式组」（如意资源 NBA 实测：全片被采集云
 * 重新切片，DISCONTINUITY 每 6 片机械打一个、388 组全同构，广告组与正片
 * 同目录、同分辨率、同分组，URL/目录/时长规则全部失效；唯一播放列表层
 * 信号是广告被原样插入两次——EXTINF 时长序列 [4,4,4,4,4,1] 在第 18 与
 * 120 组精确重复，逐片抽帧确认两处都是同一博彩广告，PTS 在广告组重置
 * 而正片跨组连续）。保守判定（全部满足才剔除）：
 * 1. 机械分组：≥20 组且众数片数占比 ≥80%；
 * 2. 该组 EXTINF 序列在全表精确重复 ≥2 次且跨度 ≥5 组（正片时长序列
 *    几乎不精确重复，实测重复的正片模式都是整组等长 4s 的满组）；
 * 3. 组总时长 ≤30s 且 ≤ 全组中位时长的 90%（广告 21s vs 中位 24s）；
 * 4. 末片 ≤1.5s（广告尾片；正片短片随机出现在组内任意位置，末位短尾
 *    的满组模式重复才是插入广告的指纹）。
 * 只出现一次的同类广告覆盖不到（宁漏删不误伤）；末组即使命中也保留
 * （片尾组短尾是正常收尾）。
 */
function stripRepeatedAdGroups(m3u8Content: string): string {
  if (!m3u8Content) return '';
  const lines = m3u8Content.split('\n');
  const isDisc = (l: string) => l.trim() === '#EXT-X-DISCONTINUITY';
  const isSegment = (l: string) => {
    const t = l.trim();
    return t !== '' && !t.startsWith('#');
  };
  const groups = scanGroups(lines, isDisc, isSegment).filter((g) => g.count > 0);
  if (groups.length < 20) return m3u8Content;
  const countFreq = new Map<number, number>();
  for (const g of groups) countFreq.set(g.count, (countFreq.get(g.count) ?? 0) + 1);
  const modalShare = Math.max(...countFreq.values()) / groups.length;
  if (modalShare < 0.8) return m3u8Content;
  const sortedSeconds = groups.map((g) => g.seconds).sort((a, b) => a - b);
  const medianSeconds = sortedSeconds[Math.floor(sortedSeconds.length / 2)];
  if (medianSeconds <= 0) return m3u8Content;

  const patterns = groups.map((g) => {
    const durs: number[] = [];
    for (let i = g.start; i < g.end; i++) {
      const m = lines[i].trim().match(/^#EXTINF:([\d.]+)/);
      if (m) durs.push(parseFloat(m[1]) || 0);
    }
    return durs;
  });
  const patternIdx = new Map<string, number[]>();
  patterns.forEach((durs, idx) => {
    const key = durs.map((d) => d.toFixed(3)).join(',');
    const arr = patternIdx.get(key) ?? [];
    arr.push(idx);
    patternIdx.set(key, arr);
  });

  const drop = new Array<boolean>(lines.length).fill(false);
  groups.forEach((g, idx) => {
    if (idx === groups.length - 1) return;
    const durs = patterns[idx];
    if (durs.length === 0) return;
    if (g.seconds <= 0 || g.seconds > 30 || g.seconds > medianSeconds * 0.9) return;
    if (durs[durs.length - 1] > 1.5) return;
    const same = patternIdx.get(durs.map((d) => d.toFixed(3)).join(',')) ?? [];
    if (same.length < 2 || Math.max(...same) - Math.min(...same) < 5) return;
    if (g.discLine >= 0) drop[g.discLine] = true;
    for (let i = g.start; i < g.end; i++) {
      const t = lines[i].trim();
      if (t.startsWith('#EXT-X-KEY') || t.startsWith('#EXT-X-MAP') || t === '#EXT-X-ENDLIST') continue;
      if (
        g.discLine < 0 &&
        (t === '#EXTM3U' ||
          t.startsWith('#EXT-X-VERSION') ||
          t.startsWith('#EXT-X-TARGETDURATION') ||
          t.startsWith('#EXT-X-PLAYLIST-TYPE') ||
          t.startsWith('#EXT-X-MEDIA-SEQUENCE') ||
          t.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE') ||
          t.startsWith('#EXT-X-INDEPENDENT-SEGMENTS') ||
          t.startsWith('#EXT-X-START'))
      ) {
        continue;
      }
      drop[i] = true;
    }
  });
  if (!drop.some(Boolean)) return m3u8Content;
  return lines.filter((_, idx) => !drop[idx]).join('\n');
}

/** 清除首个分片之前的 DISCONTINUITY：其前没有媒体内容，标记无语义（hls.js 的 cc 从 0 开始） */
function stripLeadingDisc(content: string): string {
  const lines = content.split('\n');
  const firstSeg = lines.findIndex((l) => {
    const t = l.trim();
    return t !== '' && !t.startsWith('#');
  });
  if (firstSeg <= 0) return content;
  const kept = lines.filter((l, i) => !(i < firstSeg && l.trim() === '#EXT-X-DISCONTINUITY'));
  return kept.length === lines.length ? content : kept.join('\n');
}

/** 分片所在目录（去掉文件名与查询串）；本站代理地址先解出真实 URL 再取目录 */
function segmentDir(line: string): string {
  let t = line.trim();
  const proxyIdx = t.indexOf('url=');
  if (isProxiedUri(t) && proxyIdx >= 0) {
    try {
      t = decodeURIComponent(t.slice(proxyIdx + 4));
    } catch {
      /* 解码失败按原样处理 */
    }
  }
  t = t.split(/[?#]/)[0];
  const slash = t.lastIndexOf('/');
  return slash >= 0 ? t.slice(0, slash) : '';
}

/**
 * 剔除「异目录短组」广告段（森林资源实测：正片分片在
 * /20261223/BN3nZ9PN/1500kb/hls/，片头与中插各有一组 25.8s/9 片广告，
 * 分片在完全不同的 /20261009/RCP0FQBQ/9622kb/hls/ 目录；片头组之前没有
 * DISCONTINUITY，片头启发式覆盖不到）。
 * 保守判定（全部满足才剔除）：
 * 1. 存在明确主目录：占比最高的分片目录占全部分片 ≥70%（否则整表不动，
 *    避免多目录封装的正片被误判）；
 * 2. 该组全部分片都不在主目录（整组异源）；
 * 3. 组时长 ≤90s（广告量级），且删后仍有主目录分片保留。
 * 组内 EXT-X-KEY / EXT-X-MAP 保留，与其他规则同理。
 */
function stripForeignDirAdGroups(m3u8Content: string): string {
  if (!m3u8Content) return '';
  const lines = m3u8Content.split('\n');
  const isDisc = (l: string) => l.trim() === '#EXT-X-DISCONTINUITY';
  const isSegment = (l: string) => {
    const t = l.trim();
    return t !== '' && !t.startsWith('#');
  };

  const dirCount = new Map<string, number>();
  let total = 0;
  for (const l of lines) {
    if (!isSegment(l)) continue;
    total += 1;
    const d = segmentDir(l);
    dirCount.set(d, (dirCount.get(d) ?? 0) + 1);
  }
  if (total === 0) return m3u8Content;
  let mainDir = '';
  let mainCount = 0;
  for (const [d, c] of dirCount) {
    if (c > mainCount) {
      mainDir = d;
      mainCount = c;
    }
  }
  // 主目录可以是空串：杏吧旧条目（ppvod 注入式）正片分片是裸文件名（相对子列表
  // 所在目录），广告组却在异目录绝对路径下。空串同样是明确主目录，不能因此跳过，
  // 否则直连路径片头广告删不掉（代理重写后分片变全路径反而能删，两条路径不一致）。
  if (mainCount / total < 0.7) return m3u8Content;

  const groups = scanGroups(lines, isDisc, isSegment);
  if (groups.length < 2) return m3u8Content;
  const drop = new Array<boolean>(lines.length).fill(false);
  for (const g of groups) {
    if (g.count === 0 || g.seconds <= 0 || g.seconds > 90) continue;
    let allForeign = true;
    for (let i = g.start; i < g.end; i++) {
      if (isSegment(lines[i]) && segmentDir(lines[i]) === mainDir) {
        allForeign = false;
        break;
      }
    }
    if (!allForeign) continue;
    if (g.discLine >= 0) drop[g.discLine] = true;
    for (let i = g.start; i < g.end; i++) {
      const t = lines[i].trim();
      if (t.startsWith('#EXT-X-KEY') || t.startsWith('#EXT-X-MAP') || t === '#EXT-X-ENDLIST') continue;
      // 片头广告组与播放列表头同组（首个 DISCONTINUITY 之前）：头标签必须保留，
      // 否则剔除后缺 #EXTM3U / TARGETDURATION，hls.js 报 levelParsingError
      // （杏吧实测：异目录片头广告 9 片与列表头同组，整组删除把头一起删掉）。
      if (
        g.discLine < 0 &&
        (t === '#EXTM3U' ||
          t.startsWith('#EXT-X-VERSION') ||
          t.startsWith('#EXT-X-TARGETDURATION') ||
          t.startsWith('#EXT-X-PLAYLIST-TYPE') ||
          t.startsWith('#EXT-X-MEDIA-SEQUENCE') ||
          t.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE') ||
          t.startsWith('#EXT-X-INDEPENDENT-SEGMENTS') ||
          t.startsWith('#EXT-X-START'))
      ) {
        continue;
      }
      drop[i] = true;
    }
  }
  if (!drop.some(Boolean)) return m3u8Content;
  return lines.filter((_, idx) => !drop[idx]).join('\n');
}

/**
 * 清除采集云机械插入的 DISCONTINUITY（Hsck 实测）：标记夹在 #EXTINF 与其
 * 分片 URI 之间（不规范位置），每约 5 片一个，正片 248 片共 54 个；分片
 * PTS 实测连续（逐片 ffprobe 验证），标记不代表真实时间线断裂。hls.js 对
 * 每个标记都切换 continuity counter 并重算时间戳偏移，Safari MSE 下表现为
 * 广告后正片画面闪烁、进度跳变，起播还可能长时间黑屏转圈（进而触发播放器
 * 看门狗关广告过滤重试，片头广告反而被播出来）。
 * 保守判定（全部满足才删）：标记紧跟在 #EXTINF 之后、下一行是分片 URI，
 * 且该分片与前一个分片同目录。标准位置（#EXTINF 之前）的标记一律保留——
 * dytt 式源的正片段边界就是那种位置且 PTS 真跳变，删了会破坏时间轴；
 * 异目录边界（广告组衔接处）也保留，交给异目录规则整组处理。
 */
function stripMechanicalDisc(content: string): string {
  const lines = content.split('\n');
  const isDisc = (l: string) => l.trim() === '#EXT-X-DISCONTINUITY';
  const isSegment = (l: string) => {
    const t = l.trim();
    return t !== '' && !t.startsWith('#');
  };
  const drop = new Array<boolean>(lines.length).fill(false);
  let prevSegDir: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    if (isSegment(lines[i])) {
      prevSegDir = segmentDir(lines[i]);
      continue;
    }
    if (!isDisc(lines[i]) || prevSegDir === null) continue;
    // 紧跟 #EXTINF 之后、下一非空行是分片 URI，且与前一分片同目录
    if (!lines[i - 1]?.trim().startsWith('#EXTINF:')) continue;
    let j = i + 1;
    while (j < lines.length && lines[j].trim() === '') j += 1;
    if (j >= lines.length || !isSegment(lines[j])) continue;
    if (segmentDir(lines[j]) !== prevSegDir) continue;
    drop[i] = true;
  }
  if (!drop.some(Boolean)) return content;
  return lines.filter((_, idx) => !drop[idx]).join('\n');
}

/**
 * 解析 TS 分片头部第一个视频 PES 的 PTS（秒）。只看前若干 TS 包，
 * 找不到返回 null。广告组与正片同目录同分组时（见下），PTS 是
 * 播放列表之外唯一可靠的区分信号。
 */
export function parseFirstVideoPts(data: Uint8Array): number | null {
  for (let off = 0; off + 188 <= data.length; off += 188) {
    if (data[off] !== 0x47) continue;
    const pusi = (data[off + 1] >> 6) & 1;
    if (!pusi) continue;
    const afc = (data[off + 3] >> 4) & 3;
    let pos = off + 4;
    if (afc === 2 || afc === 3) pos += 1 + data[pos];
    if (pos + 14 > off + 188) continue;
    if (data[pos] !== 0x00 || data[pos + 1] !== 0x00 || data[pos + 2] !== 0x01) continue;
    const sid = data[pos + 3];
    if (sid < 0xe0 || sid > 0xef) continue; // 只认视频流
    if (!((data[pos + 7] >> 7) & 1)) continue; // 无 PTS
    const b = data.subarray(pos + 9, pos + 14);
    const pts =
      (((b[0] >> 1) & 7) * 2 ** 30) +
      (b[1] << 22) +
      (((b[2] >> 1) & 0x7f) << 15) +
      (b[3] << 7) +
      ((b[4] >> 1) & 0x7f);
    return pts / 90000;
  }
  return null;
}

/** Range 拉分片头部（最多 64KB）解析 PTS；失败/超时返回 null（调用方放行不删） */
async function fetchSegmentPts(url: string): Promise<number | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(url, {
      headers: { Range: 'bytes=0-65535' },
      signal: controller.signal,
    });
    if (!res.ok && res.status !== 206) return null;
    if (!res.body) {
      const buf = new Uint8Array(await res.arrayBuffer());
      return parseFirstVideoPts(buf.subarray(0, 65536));
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < 65536) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.length;
      }
    }
    try {
      await reader.cancel();
    } catch {
      /* 已读完或连接已关，忽略 */
    }
    const buf = new Uint8Array(Math.min(total, 65536));
    let offset = 0;
    for (const c of chunks) {
      if (offset >= buf.length) break;
      buf.set(c.subarray(0, buf.length - offset), offset);
      offset += c.length;
    }
    return parseFirstVideoPts(buf);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 剔除「等长切片广告组」（如意资源实测：地狱大状每集约 7~11 分钟处
 * 插入一组博彩广告，全片机械分组每组 5~6 片，广告组与正片同目录、
 * 同组大小，时长序列 [4,4,4,4,3.88] 与正片组 [4,4,4,4,3.48] 无异，
 * URL/目录/时长/重复模式规则全部失效；逐片 ffprobe 确认广告为
 * 1280x720、正片 1920x1080，且广告首片 PTS 重置回片头值（1.48s），
 * 正片 PTS 与播放位置连续）。播放列表层无法区分，只能探针确证：
 * 1. 候选组：机械分组（≥20 组、众数片数 ≥5 且占比 ≥80%）中，
 *    前 count-1 片恰好各 4.000s、末片 0.5~3.99s、组时长 ≤30s、
 *    起始位置 ≥180s 的非首末组（广告按 4s 等长切片的指纹；
 *    全 14 集实测每集候选 1~6 组，其中恰 1 组是广告）；
 * 2. 对候选组首片与全表首片各 Range 拉 64KB 解析视频 PTS：
 *    候选 PTS 回到片头附近（< 首片 PTS+30）且比按播放位置推算的
 *    期望 PTS 小 60s 以上，才判定为插入广告并整组剔除；
 * 3. 探针失败/超时/CORS 拦截一律放行保留（宁漏删不误伤正片）。
 * 候选过多（>16 组）说明该源切片方式不同，整表不动。
 */
const ptsProbeCache = new Map<string, Promise<number | null>>();
function fetchSegmentPtsCached(url: string): Promise<number | null> {
  let hit = ptsProbeCache.get(url);
  if (!hit) {
    if (ptsProbeCache.size > 200) ptsProbeCache.clear();
    hit = fetchSegmentPts(url);
    ptsProbeCache.set(url, hit);
  }
  return hit;
}

export async function stripExactSliceAdGroups(
  m3u8Content: string,
  baseUrl: string | undefined
): Promise<string> {
  if (!m3u8Content || !/^#EXTINF:/m.test(m3u8Content)) return m3u8Content;
  const lines = m3u8Content.split('\n');
  const isDisc = (l: string) => l.trim() === '#EXT-X-DISCONTINUITY';
  const isSegment = (l: string) => {
    const t = l.trim();
    return t !== '' && !t.startsWith('#');
  };
  const groups = scanGroups(lines, isDisc, isSegment).filter((g) => g.count > 0);
  if (groups.length < 20) return m3u8Content;
  const countFreq = new Map<number, number>();
  for (const g of groups) countFreq.set(g.count, (countFreq.get(g.count) ?? 0) + 1);
  let modalCount = 0;
  let modalFreq = 0;
  for (const [c, f] of countFreq) {
    if (f > modalFreq) {
      modalCount = c;
      modalFreq = f;
    }
  }
  if (modalCount < 5 || modalFreq / groups.length < 0.8) return m3u8Content;

  const groupSegLines = (g: AdGroupScan): string[] => {
    const segs: string[] = [];
    for (let i = g.start; i < g.end; i++) if (isSegment(lines[i])) segs.push(lines[i].trim());
    return segs;
  };
  const groupDurs = (g: AdGroupScan): number[] => {
    const durs: number[] = [];
    for (let i = g.start; i < g.end; i++) {
      const m = lines[i].trim().match(/^#EXTINF:([\d.]+)/);
      if (m) durs.push(parseFloat(m[1]) || 0);
    }
    return durs;
  };

  interface Candidate {
    group: AdGroupScan;
    startSeconds: number;
    firstSeg: string;
  }
  const candidates: Candidate[] = [];
  let elapsed = 0;
  groups.forEach((g, idx) => {
    const startSeconds = elapsed;
    elapsed += g.seconds;
    if (idx === 0 || idx === groups.length - 1) return;
    if (g.count !== modalCount || g.seconds <= 0 || g.seconds > 30) return;
    if (startSeconds < 180) return;
    const durs = groupDurs(g);
    if (durs.length !== g.count) return;
    if (!durs.slice(0, -1).every((d) => Math.abs(d - 4) < 0.001)) return;
    const last = durs[durs.length - 1];
    if (last < 0.5 || last >= 3.99) return;
    const segs = groupSegLines(g);
    if (segs.length === 0) return;
    candidates.push({ group: g, startSeconds, firstSeg: segs[0] });
  });
  if (candidates.length === 0 || candidates.length > 16) return m3u8Content;

  const refSegs = groupSegLines(groups[0]);
  if (refSegs.length === 0) return m3u8Content;
  // 首片与候选组首片并行探针，避免串行 RTT 拖慢起播
  const [refPts, ...candidatePts] = await Promise.all([
    fetchSegmentPtsCached(makeAbsolute(refSegs[0], baseUrl)),
    ...candidates.map((c) => fetchSegmentPtsCached(makeAbsolute(c.firstSeg, baseUrl))),
  ]);
  if (refPts === null) return m3u8Content;
  const verdicts = candidates.map((c, i) => {
    const pts = candidatePts[i];
    if (pts === null) return false;
    return pts < refPts + 30 && refPts + c.startSeconds - pts > 60;
  });
  const drop = new Array<boolean>(lines.length).fill(false);
  let dropped = 0;
  candidates.forEach((c, i) => {
    if (!verdicts[i]) return;
    dropped += 1;
    const g = c.group;
    if (g.discLine >= 0) drop[g.discLine] = true;
    for (let k = g.start; k < g.end; k++) {
      const t = lines[k].trim();
      if (t.startsWith('#EXT-X-KEY') || t.startsWith('#EXT-X-MAP') || t === '#EXT-X-ENDLIST') continue;
      drop[k] = true;
    }
  });
  if (dropped === 0) return m3u8Content;
  return lines.filter((_, idx) => !drop[idx]).join('\n');
}

/**
 * 广告过滤总入口（播放 loader 与下载解析共用），按可靠度依次：
 * 1. 异目录短组（森林式片头/中插广告，整组异源目录）；
 * 2. URL 特征中插段（adjump 等，任意位置）；
 * 3. 长正片段之间的超短插入段（纯时长型中插广告）；
 * 4. 片头无特征插入段（dytt 式，位置+短小启发式）；
 * 最后统一清掉首分片前失去语义的 DISCONTINUITY。
 */
export function stripAdGroups(m3u8Content: string): string {
  if (!m3u8Content) return '';
  const sanitized = sanitizeM3u8(m3u8Content);
  const out = stripLeadingDisc(
    stripLeadAdGroup(
      stripInterstitialAdGroups(
        stripRepeatedAdGroups(
          stripMarkedAdGroups(stripForeignDirAdGroups(stripMechanicalDisc(sanitized)))
        )
      )
    )
  );
  // 不变式兜底：广告过滤绝不能把合法播放列表改成不可解析的列表。
  // 输入是媒体列表（有 EXTINF）时，输出必须仍有 #EXTM3U 头、TARGETDURATION
  // 与至少一个分片；任一不满足说明某条启发式误删了结构，整表回退未过滤版
  // （带广告能播，好过 levelParsingError 播不了）。杏吧片头广告与列表头同组
  // 时曾整组删头触发此错误，单点修复之外再加这层总闸。
  const isMediaPlaylist = /^#EXTINF:/m.test(sanitized);
  if (isMediaPlaylist) {
    const hasSegment = out.split('\n').some((l) => {
      const t = l.trim();
      return t !== '' && !t.startsWith('#');
    });
    const lostHeader =
      (sanitized.startsWith('#EXTM3U') && !out.startsWith('#EXTM3U')) ||
      (/^#EXT-X-TARGETDURATION:/m.test(sanitized) && !/^#EXT-X-TARGETDURATION:/m.test(out));
    if (lostHeader || !hasSegment) {
      return sanitized;
    }
    // 尾广告组与 ENDLIST 同组时曾被整组删掉 ENDLIST（Hsck/奥斯卡实测）：
    // 无 ENDLIST 会被 hls.js 当直播，duration=Infinity、黑屏转圈。丢了就补回。
    if (/^#EXT-X-ENDLIST\s*$/m.test(sanitized) && !/^#EXT-X-ENDLIST\s*$/m.test(out)) {
      return out.replace(/\s*$/, '') + '\n#EXT-X-ENDLIST\n';
    }
  }
  return out;
}
