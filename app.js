/* ============================================================================
 * Saraiki Dictionary: read-only viewer
 *
 * Loads the dictionary from a JSON file and lets you search and browse it.
 * Nothing on the page can change the data: entries are frozen when loaded, and
 * there are no editing controls.
 *
 * Contents
 *   1. Settings
 *   2. Page elements and app state
 *   3. Text helpers
 *   4. Dictionary model      entries -> headword groups -> search results
 *   5. Rendering             what appears on screen
 *   6. Loading and start-up
 *
 * Vocabulary
 *   entry     one record in the JSON file: { page, saraiki, roman, pos, definition, related }
 *   headword  an entry whose `related` flag is false
 *   group     a headword plus the related entries after it; one card on screen
 * ========================================================================= */

(function () {
  'use strict';


  /* ==========================================================================
   * 1. Settings
   * ======================================================================= */

  const DATA_URL = 'saraiki_dictionary.json';          // the dictionary file, next to this page
  const GROUPS_PER_PAGE = 30;
  const RELATED_OPEN_LIMIT = 5;                        // groups with this many related entries or fewer start expanded


  /* ==========================================================================
   * 2. Page elements and app state
   * ======================================================================= */

  const byId = id => document.getElementById(id);

  const dom = {
    search: byId('search'),
    searchOptions: byId('search-options'),
    optionsSummary: byId('options-summary'),
    inHeadword: byId('opt-headword'),
    inDefinition: byId('opt-definition'),
    letterRow: byId('letter-row'),
    resultCount: byId('result-count'),
    entryList: byId('entry-list'),
    prevPage: byId('prev-page'),
    nextPage: byId('next-page'),
    pageNumber: byId('page-number'),
    pageCount: byId('page-count'),
  };

  const state = {
    entries: [],          // every entry in dictionary order, frozen when loaded
    groups: [],           // derived from entries by rebuildGroups()
    letters: [],          // buttons for the jump-to-letter row

    options: { inHeadword: true, inDefinition: true, match: 'contains' },   // the Search options panel
    searchTerms: [],      // normalised words typed in the search box
    results: [],          // the groups being listed: every group, or the search hits
    page: 0,              // zero-based
  };


  /* ==========================================================================
   * 3. Text helpers
   * ======================================================================= */

  /**
   * Lower-cases text and strips accents, vowel marks and spelling variants, so a
   * search matches however the word was typed.
   */
  function normalize(text) {
    return (text || '')
      .replace(/<\/?u>/g, '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f\u064b-\u065f\u0670\u200c]/g, '')   // accents, Arabic vowel marks, zero-width non-joiner
      .replace(/[\u064a\u0649]/g, '\u06cc')                       // Arabic yeh and alef maksura -> Farsi yeh
      .replace(/\u0643/g, '\u06a9')                                // Arabic kaf -> Farsi kaf
      .toLowerCase();
  }

  const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => HTML_ESCAPES[character]);
  }

  /** Roman spellings may contain <u>...</u> to underline letters. Everything else is escaped. */
  function romanToHtml(text) {
    return escapeHtml(text).replace(/&lt;(\/?)u&gt;/g, '<$1u>');
  }

  /** Trims text and turns every run of spaces, tabs and line breaks into one space. */
  const tidy = text => text.replace(/\s+/g, ' ').trim();

  const formatNumber = number => number.toLocaleString();

  const plural = (count, singular, pluralForm) => `${count} ${count === 1 ? singular : pluralForm}`;


  /* ==========================================================================
   * 4. Dictionary model
   * ======================================================================= */

  // Normalised text is worked out once per entry. Entries are frozen when loaded, so
  // a cached value can never go stale.
  const searchTextCache = new WeakMap();

  function searchTextOf(entry) {
    let text = searchTextCache.get(entry);
    if (!text) {
      text = {
        saraiki: tidy(normalize(entry.saraiki)),
        roman: tidy(normalize(entry.roman)),
        definition: tidy(normalize(entry.definition)),
      };
      searchTextCache.set(entry, text);
    }
    return text;
  }

  /**
   * Splits the flat entry list into groups. A related entry belongs to the closest
   * headword above it; the first entry always starts a group.
   *
   * A group covers entries[start .. end-1]. `head` is the headword's entry object.
   */
  function buildGroups(entries) {
    const groups = [];

    entries.forEach((entry, index) => {
      let group = groups[groups.length - 1];
      if (!entry.related || !group) {
        group = { start: index, end: index, head: entry };
        groups.push(group);
      }
      group.end = index + 1;
    });

    groups.forEach(group => addSearchText(group, entries));
    return groups;
  }

  /** Adds the text a search looks through to a group. */
  function addSearchText(group, entries) {
    const members = entries.slice(group.start, group.end);
    const head = searchTextOf(group.head);

    group.headSaraiki = head.saraiki;
    group.headRoman = head.roman;
    group.relatedHeadwords = members.slice(1).map(headwordText).join('|');
    group.allText = members.map(entry => `${headwordText(entry)} ${searchTextOf(entry).definition}`).join('|');

    // Used by the Search options: headword spellings (compared whole) and definitions, kept apart.
    group.mainHeads = spellingsOf(group.head);
    group.relatedHeads = members.slice(1).flatMap(spellingsOf);
    group.headText = members.map(headwordText).join('|');
    group.defText = members.map(entry => searchTextOf(entry).definition).join('|');
  }

  /** An entry's Saraiki and roman spellings (the ones it has), normalised. */
  function spellingsOf(entry) {
    const text = searchTextOf(entry);
    return [text.saraiki, text.roman].filter(Boolean);
  }

  function headwordText(entry) {
    const text = searchTextOf(entry);
    return `${text.saraiki} ${text.roman}`;
  }

  /**
   * Finds the groups that match what was typed, best matches first, following the
   * Search options (where to look, how to match). With no search words, every group
   * is returned in dictionary order.
   */
  function searchGroups(groups, terms, options) {
    if (!terms.length) return groups;

    const rankOf = makeMatcher(terms, options);
    const hits = [];
    for (const group of groups) {
      const rank = rankOf(group);
      if (rank >= 0) hits.push({ group, rank });
    }
    hits.sort((a, b) => b.rank - a.rank);   // equal ranks keep dictionary order
    return hits.map(hit => hit.group);
  }

  /**
   * Returns a function giving a group's rank (higher is better), or -1 if it does not match.
   * It also sets group.relatedHit when a related entry's headword matched, so that list opens.
   *
   *   Contains            every word typed appears somewhere, in any order
   *   Begins / Ends / Exact   the typed text is matched as one phrase. A headword must begin with it,
   *                       end with it, or be exactly it. In definitions it must begin, end, or be
   *                       whole words (so "come" does not match "become").
   */
  function makeMatcher(terms, { inHeadword, inDefinition, match }) {
    if (match === 'contains') {
      const field = inHeadword && inDefinition ? 'allText' : inHeadword ? 'headText' : 'defText';
      return group => {
        group.relatedHit = inHeadword && terms.some(term => group.relatedHeadwords.includes(term));
        if (!terms.every(term => group[field].includes(term))) return -1;
        return inHeadword ? rankMatch(group, terms[0]) : 0;
      };
    }

    const phrase = terms.join(' ');
    const headTest = {
      begins: spelling => spelling.startsWith(phrase),
      ends: spelling => spelling.endsWith(phrase),
      exact: spelling => spelling === phrase,
    }[match];

    const word = '\\p{L}\\p{N}\\p{M}';   // what counts as part of a word
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const definitionTest = new RegExp(
      (match === 'ends' ? '' : `(?:^|[^${word}])`) + escaped + (match === 'begins' ? '' : `(?![${word}])`),
      'u');

    return group => {
      group.relatedHit = inHeadword && group.relatedHeads.some(headTest);
      if (inHeadword && group.mainHeads.some(headTest)) return 3;
      if (group.relatedHit) return 1;
      return inDefinition && definitionTest.test(group.defText) ? 0 : -1;
    };
  }

  function rankMatch(group, term) {
    if (group.headSaraiki.startsWith(term) || group.headRoman.startsWith(term)) return 3;   // headword starts with it
    if (group.headSaraiki.includes(term) || group.headRoman.includes(term)) return 2;       // headword contains it
    if (group.relatedHeadwords.includes(term)) return 1;                                    // a related headword contains it
    return 0;                                                                               // only definitions match
  }

  /**
   * The jump-to-letter row: one button for each alphabet entry, in dictionary order. An alphabet
   * entry is a headword that is a single letter and whose definition mentions "letter", such as
   * "ب Be: The second letter of the W. P. Alphabet". Each button jumps to its own entry.
   */
  function findLetters(groups) {
    const singleLetter = /^[\u0600-\u06ff\u0750-\u077f]$/;
    const letters = [];

    groups.forEach((group, groupIndex) => {
      const isAlphabetEntry = singleLetter.test(group.headSaraiki)
        && searchTextOf(group.head).definition.includes('letter');
      if (isAlphabetEntry) letters.push({ letter: group.head.saraiki.trim(), firstGroup: groupIndex });
    });

    return letters;
  }

  function rebuildGroups() {
    state.groups = buildGroups(state.entries);
    state.letters = findLetters(state.groups);
  }

  /** Re-runs the search box against the current groups. */
  function runSearch({ resetPage }) {
    state.searchTerms = normalize(dom.search.value).split(/\s+/).filter(Boolean);
    state.results = searchGroups(state.groups, state.searchTerms, state.options);
    if (resetPage) state.page = 0;
  }

  const optionsAreDefault = () =>
    state.options.inHeadword && state.options.inDefinition && state.options.match === 'contains';

  /**
   * Reads the Search options boxes into state.options, and shows a short summary beside the
   * panel heading while they differ from the default. One of Headword / Definition always stays ticked.
   */
  function readSearchOptions(changed = dom.inHeadword) {
    if (!dom.inHeadword.checked && !dom.inDefinition.checked) changed.checked = true;

    const match = dom.searchOptions.querySelector('input[name="match"]:checked');
    state.options = { inHeadword: dom.inHeadword.checked, inDefinition: dom.inDefinition.checked, match: match.value };

    const parts = [];
    if (!state.options.inHeadword) parts.push('Definition only');
    if (!state.options.inDefinition) parts.push('Headword only');
    if (state.options.match !== 'contains') parts.push(match.closest('label').textContent.trim());
    dom.optionsSummary.textContent = parts.join(' \u00b7 ');
  }


  /* ==========================================================================
   * 5. Rendering
   * ======================================================================= */

  /** Saraiki spelling, roman spelling and part of speech, as plain text. */
  function headingHtml(entry) {
    const saraiki = entry.saraiki
      ? `<span class="saraiki" lang="skr" dir="rtl">${escapeHtml(entry.saraiki)}</span>`
      : '';
    const roman = entry.roman ? `<span class="roman">${romanToHtml(entry.roman)}</span>` : '';
    const pos = entry.pos ? `<span class="pos">${escapeHtml(entry.pos)}</span>` : '';
    return saraiki + roman + pos;
  }

  /** One entry as plain text. Only headwords show their page here. */
  function entryTextHtml(entry, { showPage }) {
    return `
      <div class="entry-head">
        ${headingHtml(entry)}
        ${showPage ? `<span class="page-ref">p. ${escapeHtml(entry.page)}</span>` : ''}
      </div>
      <p class="definition">${escapeHtml(entry.definition)}</p>`;
  }

  /** A group starts expanded if it has few related entries, or if the search matched one of them. */
  function startsOpen(group) {
    const relatedCount = group.end - group.start - 1;
    return relatedCount <= RELATED_OPEN_LIMIT
      || (state.searchTerms.length > 0 && Boolean(group.relatedHit));
  }

  function relatedHtml(group) {
    const relatedEntries = state.entries.slice(group.start + 1, group.end);

    const items = relatedEntries.map(entry => `
        <div class="related-entry">
          ${entryTextHtml(entry, { showPage: false })}
        </div>`).join('');

    const summary = plural(relatedEntries.length, 'related entry', 'related entries');
    return `<details class="related"${startsOpen(group) ? ' open' : ''}><summary>${summary}</summary>${items}</details>`;
  }

  function groupHtml(group) {
    const hasRelated = group.end - group.start > 1;

    return `
      <article class="entry" data-index="${group.start}">
        ${entryTextHtml(group.head, { showPage: true })}
        ${hasRelated ? relatedHtml(group) : ''}
      </article>`;
  }

  function noMatchesHtml() {
    const loosen = optionsAreDefault() ? '' : ' Or loosen the search options.';
    return `<p class="message">No matches. Try fewer letters or a different spelling.${loosen}</p>`;
  }

  /** Draws the current page of results. */
  function renderPage() {
    const pageCount = Math.max(1, Math.ceil(state.results.length / GROUPS_PER_PAGE));
    state.page = Math.min(Math.max(state.page, 0), pageCount - 1);

    const first = state.page * GROUPS_PER_PAGE;
    const shown = state.results.slice(first, first + GROUPS_PER_PAGE);

    dom.entryList.innerHTML = shown.length ? shown.map(group => groupHtml(group)).join('') : noMatchesHtml();

    const listed = state.searchTerms.length ? 'matches' : 'headwords';
    dom.resultCount.textContent = shown.length
      ? `${formatNumber(first + 1)}\u2013${formatNumber(first + shown.length)} of ${formatNumber(state.results.length)} ${listed}`
      : '0 matches';

    dom.pageNumber.value = state.page + 1;
    dom.pageNumber.max = pageCount;
    dom.pageCount.textContent = `of ${formatNumber(pageCount)}`;
    dom.prevPage.disabled = state.page === 0;
    dom.nextPage.disabled = state.page >= pageCount - 1;
  }

  function renderLetterRow() {
    dom.letterRow.innerHTML = state.letters
      .map(({ letter, firstGroup }) => `<button type="button" lang="skr" data-group="${firstGroup}">${escapeHtml(letter)}</button>`)
      .join('');
  }

  /** The card for the headword at entries[index], if it is on the current page. */
  const entryElement = index => dom.entryList.querySelector(`.entry[data-index="${index}"]`);

  const scrollToTop = () => dom.resultCount.scrollIntoView();

  function goToPage(page) {
    state.page = page;
    renderPage();
    scrollToTop();
  }


  /* ==========================================================================
   * 6. Loading and start-up
   * ======================================================================= */

  /** Takes the parsed JSON, builds everything, and shows the first page. */
  function start(data) {
    const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    if (!Array.isArray(data) || !data.every(isObject)) throw new Error('Expected a list of entries.');

    state.entries = data.map(entry => Object.freeze(entry));

    rebuildGroups();
    runSearch({ resetPage: true });
    renderLetterRow();
    renderPage();
  }

  async function loadFromUrl() {
    dom.resultCount.textContent = 'Loading the dictionary\u2026';
    try {
      const response = await fetch(DATA_URL, { cache: 'no-cache' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      start(await response.json());
    } catch (error) {
      console.error(error);
      showLoadError();
    }
  }

  /** Browsers refuse to fetch files when a page is opened straight from disk, so offer a file picker. */
  function showLoadError() {
    dom.resultCount.textContent = '';
    dom.entryList.innerHTML = `
      <div class="load-error">
        <p>Couldn\u2019t load <code>${escapeHtml(DATA_URL)}</code>. If you opened this page straight from
           your computer, your browser blocks that. Choose the file instead:</p>
        <input type="file" id="data-file" accept=".json,application/json" aria-label="Choose the dictionary JSON file">
      </div>`;
    byId('data-file').addEventListener('change', loadFromFile);
  }

  async function loadFromFile(event) {
    const file = event.target.files[0];
    if (!file) return;
    try {
      start(JSON.parse(await file.text()));
    } catch (error) {
      console.error(error);
      dom.resultCount.textContent = 'That file is not a dictionary JSON file.';
    }
  }

  function onLetterClick(event) {
    const button = event.target.closest('button');
    if (!button) return;

    dom.search.value = '';
    runSearch({ resetPage: false });
    const group = state.groups[Number(button.dataset.group)];
    state.page = Math.floor(Number(button.dataset.group) / GROUPS_PER_PAGE);
    renderPage();
    (entryElement(group.start) || dom.resultCount).scrollIntoView();   // land on the letter's own entry
  }

  function bindEvents() {
    dom.search.addEventListener('input', () => {
      runSearch({ resetPage: true });
      renderPage();
    });
    dom.searchOptions.addEventListener('change', event => {
      readSearchOptions(event.target);
      runSearch({ resetPage: true });
      renderPage();
    });
    dom.prevPage.addEventListener('click', () => goToPage(state.page - 1));
    dom.nextPage.addEventListener('click', () => goToPage(state.page + 1));
    dom.pageNumber.addEventListener('change', () => goToPage((Number(dom.pageNumber.value) || 1) - 1));
    dom.letterRow.addEventListener('click', onLetterClick);
  }

  bindEvents();
  readSearchOptions();   // a browser may restore the ticked boxes after a reload
  loadFromUrl();

})();
