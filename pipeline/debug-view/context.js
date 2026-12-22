/**
 * The values every section of the pipeline debug page reads, worked out once from the run's debug
 * data (see pipeline/index.js's debugData), plus the small formatting helpers the sections share.
 */

/** Must match tabloid_generator REF_NUMBERS_COUNT for article [1][2] numbering */
export const TOP_K_REFS = 50;
export const WIKI_BASE = 'https://en.wikipedia.org/wiki/';

export function wikiUrl(title) {
  return WIKI_BASE + encodeURIComponent(title.replace(/ /g, '_'));
}

export function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Strip [REF] placeholders and wiki markup for display. */
export function cleanSentence(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/\[REF\]/g, '')
    .replace(/''/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** Flatten extracted (search term -> citations) into deduped list. */
export function flattenExtracted(extracted) {
  const seen = new Set();
  const citations = [];
  for (const searchTerm of Object.keys(extracted ?? {})) {
    const items = extracted[searchTerm];
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const link = item?.link;
      const title = item?.title ?? '';
      const content = cleanSentence(item?.content ?? '');
      const key = link + '|' + title;
      if (seen.has(key)) continue;
      seen.add(key);
      citations.push({ link, title, content, searchTerm });
    }
  }
  return citations;
}

/** Extract used ref IDs from text containing [phrase](id) markdown. */
export function extractUsedRefIdsFromText(text) {
  if (!text || typeof text !== 'string') return [];
  const ids = [];
  const regex = /\[[^\]]*\]\((\d+)\)/g;
  let match;
  while ((match = regex.exec(text)) !== null) {
    ids.push(parseInt(match[1], 10));
  }
  return ids;
}

/** Parse tabloid raw output to get article structure and used ref IDs. */
export function parseTabloidArticle(rawOutput) {
  if (!rawOutput || typeof rawOutput !== 'string') return null;
  let content = rawOutput.trim();
  const codeBlockMatch = content.match(/^```(?:json)?\s*([\s\S]*?)```\s*$/);
  if (codeBlockMatch) content = codeBlockMatch[1].trim();
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  const article = parsed?.article ?? parsed;
  if (!article) return null;

  const allUsedRefIds = new Set();

  const intro = article.intro;
  const introUsedRefIds = [];
  if (intro) {
    const introParagraphs = Array.isArray(intro) ? intro : [intro];
    for (const paragraph of introParagraphs) {
      const rawText = typeof paragraph === 'string' ? paragraph : paragraph?.text ?? '';
      for (const id of extractUsedRefIdsFromText(rawText)) {
        introUsedRefIds.push(id);
        allUsedRefIds.add(id);
      }
    }
  }

  const sections = (article.sections ?? []).map((section) => {
    const heading = section.heading ?? '';
    const usedRefIds = [];
    for (const paragraph of section.paragraphs ?? []) {
      for (const id of extractUsedRefIdsFromText(
        typeof paragraph === 'string' ? paragraph : paragraph?.text ?? ''
      )) {
        usedRefIds.push(id);
        allUsedRefIds.add(id);
      }
    }
    return { heading, usedRefIds };
  });

  const conclusion = article.conclusion;
  const conclusionUsedRefIds = [];
  if (conclusion) {
    const conclusionParagraphs = Array.isArray(conclusion) ? conclusion : [conclusion];
    for (const paragraph of conclusionParagraphs) {
      const rawText = typeof paragraph === 'string' ? paragraph : paragraph?.text ?? '';
      for (const id of extractUsedRefIdsFromText(rawText)) {
        conclusionUsedRefIds.push(id);
        allUsedRefIds.add(id);
      }
    }
  }

  return {
    sections,
    introUsedRefIds,
    conclusionUsedRefIds,
    allUsedRefIds: Array.from(allUsedRefIds),
  };
}

/** Get deduped article titles from search_query_article_titles. */
export function dedupedArticles(searchQueryArticleTitles) {
  const seen = new Set();
  for (const titles of Object.values(searchQueryArticleTitles ?? {})) {
    for (const title of titles) {
      seen.add(title);
    }
  }
  return Array.from(seen);
}

export function formatTime(timeMs) {
  if (timeMs >= 1000) return `${(timeMs / 1000).toFixed(2)}s`;
  return `${Math.round(timeMs)}ms`;
}

/** Format message content for display: preserve newlines, pretty-print JSON when detectable. */
export function formatMessageContent(content) {
  if (!content || typeof content !== 'string') return '';
  const trimmed = content.trim();
  if (!trimmed) return '';
  const jsonMatch = trimmed.match(/\n\nAngles to filter:\s*\n([\s\S]*)$/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[1].trim());
      const pretty = JSON.stringify(parsed, null, 2);
      const before = trimmed.slice(0, jsonMatch.index) + '\n\nAngles to filter:\n';
      return escapeHtml(before + pretty);
    } catch {
      // Fall through to plain escape
    }
  }
  return escapeHtml(content);
}

/** Format tabloid user message: pretty-print the embedded JSON (candidateArguments). */
export function formatTabloidUserContent(content) {
  if (!content || typeof content !== 'string') return '';
  const trimmed = content.trim();
  if (!trimmed) return '';
  const jsonMatch = trimmed.match(/Source material[^\n]*\n([\s\S]*?)(?:\n\n|$)/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[1].trim());
      const pretty = JSON.stringify(parsed, null, 2);
      const startOfJson = trimmed.indexOf(jsonMatch[1]);
      const before = trimmed.slice(0, startOfJson);
      const after = trimmed.slice(startOfJson + jsonMatch[1].length);
      return escapeHtml(before + pretty + after);
    } catch {
      // Fall through
    }
  }
  return escapeHtml(content);
}

/** Everything the page sections read, derived once from the run's debug data. */
export function buildContext(data) {
  const conspiracy = data.conspiracy;
  const wikisFetched = data.wikisFetched;
  const wikisFiltered = data.wikisFiltered;
  const extracted = data.extracted;
  const runStats = data.runStats;

  const topic = conspiracy?.topic ?? wikisFetched?.query ?? wikisFiltered?.query ?? data.slug;
  const angles = conspiracy?.angles ?? [];
  const consolidatedSearchQueries = conspiracy?.search_queries ?? [];
  const tabloidArticle = parseTabloidArticle(data.tabloidRawOutput);
  const usedRefIdsSet = new Set(tabloidArticle?.allUsedRefIds ?? []);
  const conspiratorArgCount = angles.length;
  const conspiratorSearchTermCount = consolidatedSearchQueries.length > 0
    ? consolidatedSearchQueries.length
    : [...new Set(angles.flatMap((a) => a.search_queries ?? []))].length;
  const tabloidSectionCount = tabloidArticle?.sections?.length ?? 0;
  const tabloidLinkCount = usedRefIdsSet.size;
  const searchQueryArticleTitles = wikisFetched?.search_query_article_titles ?? wikisFiltered?.search_query_article_titles ?? {};
  const dedupedTitles = dedupedArticles(searchQueryArticleTitles);
  const filteredPages = wikisFiltered?.pages ?? [];
  const filteredTitlesSet = new Set((wikisFiltered?.pages ?? []).map((p) => p?.title).filter(Boolean));
  const stages = runStats?.stages ?? [];
  const refStats = runStats?.refStats;
  const deadLinksList = refStats?.deadLinks ?? [];

  /** Build refs per term: merge valid (from extracted) + dead (from runStats), sorted by rank. */
  function buildRefsPerTerm() {
    const byTerm = {};
    for (const searchTerm of Object.keys(extracted ?? {})) {
      const items = extracted[searchTerm];
      if (!Array.isArray(items)) continue;
      const refs = items.map((item) => ({
        ...item,
        rank: item.rank ?? 999,
        dead: false,
      }));
      const deadForTerm = deadLinksList.filter((d) => d.searchTerm === searchTerm);
      for (const d of deadForTerm) {
        refs.push({ link: d.url, title: d.title ?? d.url, content: d.content ?? '', rank: d.rank ?? 999, dead: true, deadReason: d.reason });
      }
      refs.sort((a, b) => a.rank - b.rank);
      byTerm[searchTerm] = refs;
    }
    const orphanDead = deadLinksList.filter((d) => !d.searchTerm);
    if (orphanDead.length > 0) {
      byTerm['Dead links (term unknown)'] = orphanDead.map((d, i) => ({
        link: d.url,
        title: d.title ?? d.url,
        content: d.content ?? '',
        rank: i + 1,
        dead: true,
        deadReason: d.reason,
      }));
    }
    return byTerm;
  }

  const refsPerTerm = buildRefsPerTerm();
  const allValidRefs = flattenExtracted(extracted);
  const urlToRefNum = new Map();
  allValidRefs.slice(0, TOP_K_REFS).forEach((ref, index) => {
    if (ref.link && !urlToRefNum.has(ref.link)) urlToRefNum.set(ref.link, index + 1);
  });

  /** Build refNum -> citation for used-ref lookup (1-based). */
  const refNumToCitation = new Map();
  allValidRefs.slice(0, TOP_K_REFS).forEach((ref, index) => {
    refNumToCitation.set(index + 1, ref);
  });

  const linkStats = data.linkStats;
  const conspiratorRawInput = data.conspiratorRawInput;
  const conspiratorRawOutput = data.conspiratorRawOutput;
  const tabloidRawInput = data.tabloidRawInput;
  const tabloidRawOutput = data.tabloidRawOutput;
  const counterarguerRawInput = data.counterarguerRawInput;
  const counterarguerRawOutput = data.counterarguerRawOutput;

  const validCount = (linkStats?.results ?? []).filter((r) => r.linkStatus === 'probably_valid').length;
  const whitelistedCount = (linkStats?.results ?? []).filter((r) => r.linkStatus === 'whitelisted').length;
  const validationChecks = linkStats?.linkCount ?? linkStats?.results?.length ?? 0;
  const validLinksCount = validCount + whitelistedCount;
  const rawExtractedCount = linkStats?.rawExtractedCount ?? null;

  const conspiratorStage = stages.find((s) => s.stage === 1);
  const tabloidStage = stages.find((s) => s.stage === 5);

  const navItems = [
    { id: 'overview', label: 'Overview' },
    {
      id: 'conspirator',
      label: `Conspirator (${conspiratorArgCount} argument ideas → ${conspiratorSearchTermCount} search queries)`,
    },
    {
      id: 'articles-found',
      label: `Articles found (${dedupedTitles.length} unique, ${filteredTitlesSet.size} kept)`,
    },
    {
      id: 'link-validation',
      label: `Link validation (${rawExtractedCount ?? '—'} total, ${validationChecks} checked, ${validLinksCount} valid)`,
    },
    { id: 'references', label: `References (${validLinksCount})` },
    {
      id: 'tabloid',
      label: `Tabloid (${tabloidSectionCount} sections, ${tabloidLinkCount} links)`,
    },
    ...(data.heroPhoto ? [{ id: 'hero-photo', label: 'Lead photo' }] : []),
    {
      id: 'counterarguer',
      label: `Counterarguer (RealityCheck) ${counterarguerRawInput?.sections?.length ?? 0} sections`,
    },
    { id: 'stats', label: 'Stats' },
  ];

  return {
    data,
    conspiracy,
    wikisFetched,
    wikisFiltered,
    extracted,
    runStats,
    topic,
    angles,
    consolidatedSearchQueries,
    tabloidArticle,
    usedRefIdsSet,
    conspiratorArgCount,
    conspiratorSearchTermCount,
    tabloidSectionCount,
    tabloidLinkCount,
    searchQueryArticleTitles,
    dedupedTitles,
    filteredPages,
    filteredTitlesSet,
    stages,
    refStats,
    deadLinksList,
    refsPerTerm,
    allValidRefs,
    urlToRefNum,
    refNumToCitation,
    linkStats,
    conspiratorRawInput,
    conspiratorRawOutput,
    tabloidRawInput,
    tabloidRawOutput,
    counterarguerRawInput,
    counterarguerRawOutput,
    validCount,
    whitelistedCount,
    validationChecks,
    validLinksCount,
    rawExtractedCount,
    conspiratorStage,
    tabloidStage,
    heroPhoto: data.heroPhoto,
    navItems,
  };
}
