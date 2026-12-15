import { TIER_ORDER, type AnswerEntry, type MatchMode, type RarityTier } from './types.ts';

const UK_TO_US: Record<string, string> = {
  colour: 'color',
  colours: 'colors',
  favourite: 'favorite',
  favourites: 'favorites',
  flavour: 'flavor',
  flavours: 'flavors',
  honour: 'honor',
  theatre: 'theater',
  centre: 'center',
  grey: 'gray',
  aluminium: 'aluminum',
  doughnut: 'donut',
  doughnuts: 'donuts',
  catalogue: 'catalog',
  programme: 'program',
  travelling: 'traveling',
  jewellery: 'jewelry',
  pyjamas: 'pajamas',
  yoghourt: 'yogurt',
  yoghurt: 'yogurt',
  cheque: 'check',
  tyre: 'tire',
  aeroplane: 'airplane',
  football: 'football',
};

const LEADING_ARTICLE_RE = /^(?:the|a|an)\s+/i;

const LATIN_FOLD_MAP: Record<string, string> = {
  ł: 'l',
  Ł: 'L',
  ø: 'o',
  Ø: 'O',
  æ: 'ae',
  Æ: 'AE',
  œ: 'oe',
  Œ: 'OE',
  ß: 'ss',
  ð: 'd',
  Ð: 'D',
  þ: 'th',
  Þ: 'TH',
  đ: 'd',
  Đ: 'D',
  ı: 'i',
  ŋ: 'ng',
};

const LATIN_FOLD_RE = /[łŁøØæÆœŒßðÐþÞđĐıŋ]/g;

export function stripAccents(input: string): string {
  return String(input || '')
    .replace(LATIN_FOLD_RE, (ch) => LATIN_FOLD_MAP[ch] || ch)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC');
}

export function singularizeToken(token: string): string {
  if (token.length <= 3) return token;
  if (UK_TO_US[token]) token = UK_TO_US[token];
  if (token.endsWith('ies') && token.length > 4) {
    return token.slice(0, -3) + 'y';
  }
  if (
    token.endsWith('ss') ||
    token.endsWith('us') ||
    token.endsWith('is') ||
    token.endsWith('os') ||
    token.endsWith('ics') ||
    token.endsWith('news') ||
    token.endsWith('mars') ||
    token.endsWith('texas') ||
    token.endsWith('paris') ||
    token.endsWith('wales') ||
    token.endsWith('laos')
  ) {
    return token;
  }
  if (
    (token.endsWith('ches') ||
      token.endsWith('shes') ||
      token.endsWith('xes') ||
      token.endsWith('zes') ||
      token.endsWith('oes')) &&
    token.length > 4
  ) {
    return token.slice(0, -2);
  }
  if (token.endsWith('s') && !token.endsWith('ees')) {
    return token.slice(0, -1);
  }
  return token;
}

export function normalizeGuess(raw: string, withSingular = true): string {
  let s = stripAccents(String(raw || '').trim().toLowerCase());
  s = s.replace(/&/g, ' and ');
  s = s.replace(/['’`]/g, '');
  s = s.replace(/[^\p{L}\p{N}\s]/gu, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(LEADING_ARTICLE_RE, '').trim();
  if (!s) return '';
  const tokens = s.split(' ').map((tok) => {
    if (!/^[a-z0-9]+$/.test(tok)) return tok;
    const mapped = UK_TO_US[tok] || tok;
    return withSingular ? singularizeToken(mapped) : mapped;
  });
  return tokens.join(' ');
}

export function tokenSortKey(normalized: string): string {
  if (!normalized.includes(' ')) return normalized;
  return normalized.split(' ').sort().join(' ');
}

/**
 * Lightweight phonetic skeleton (Double-Metaphone inspired) for catching
 * acoustic/transposed typos like "spagetti" -> "spaghetti" or "bartisas" -> "barista".
 */
export function phoneticKey(normalized: string): string {
  if (!normalized) return '';
  let s = normalized.replace(/\s+/g, '');
  s = s
    .replace(/ph/g, 'f')
    .replace(/ght/g, 't')
    .replace(/gh/g, 'g')
    .replace(/kn/g, 'n')
    .replace(/wr/g, 'r')
    .replace(/wh/g, 'w')
    .replace(/ck/g, 'k')
    .replace(/qu/g, 'kw')
    .replace(/sh/g, 'x')
    .replace(/ch/g, 'x')
    .replace(/th/g, '0')
    .replace(/[cq]/g, 'k')
    .replace(/z/g, 's');
  const first = s[0] || '';
  // Collapse vowels after the first character and deduplicate adjacent consonants
  const rest = s
    .slice(1)
    .replace(/[aeiouy]/g, '')
    .replace(/(.)\1+/g, '$1');
  return (first + rest).slice(0, 10);
}

/**
 * True Damerau-Levenshtein / Optimal String Alignment distance
 * (counts adjacent character transpositions like "ie" <-> "ei" as 1 edit).
 */
export function damerauLevenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const alen = a.length;
  const blen = b.length;
  if (alen === 0) return blen;
  if (blen === 0) return alen;
  if (Math.abs(alen - blen) > 3) return Math.abs(alen - blen);

  const dp: number[][] = Array.from({ length: alen + 1 }, () => new Array(blen + 1).fill(0));
  for (let i = 0; i <= alen; i++) dp[i][0] = i;
  for (let j = 0; j <= blen; j++) dp[0][j] = j;

  for (let i = 1; i <= alen; i++) {
    for (let j = 1; j <= blen; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(
        dp[i - 1][j] + 1, // deletion
        dp[i][j - 1] + 1, // insertion
        dp[i - 1][j - 1] + cost // substitution
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, dp[i - 2][j - 2] + 1); // adjacent transposition
      }
      dp[i][j] = best;
    }
  }
  return dp[alen][blen];
}

function sameLetterMultiset(a: string, b: string): boolean {
  if (a.length !== b.length || a.length < 5) return false;
  return a.split('').sort().join('') === b.split('').sort().join('');
}

export interface MatchOutcome {
  matched: boolean;
  entry: AnswerEntry | null;
  matchKind: 'none' | 'exact' | 'alias' | 'fuzzy';
  distance: number;
  closeness?: number;
}

const UNIVERSAL_EQUIVALENTS: Record<string, string[]> = {
  usa: ['united state'],
  us: ['united state'],
  america: ['united state'],
  'united state': ['usa', 'us', 'america'],
  uk: ['united kingdom', 'britain', 'great britain'],
  britain: ['united kingdom', 'uk'],
  'great britain': ['united kingdom', 'uk'],
  'united kingdom': ['uk', 'britain'],
  uae: ['united arab emirate'],
  'united arab emirate': ['uae'],
  nyc: ['new york city', 'new york'],
  sf: ['san francisco'],
  la: ['los angele'],
  dc: ['washington dc', 'washington d c'],
  psl: ['pumpkin spice latte'],
  dna: ['deoxyribonucleic acid'],
  'deoxyribonucleic acid': ['dna'],
  rna: ['ribonucleic acid'],
  'ribonucleic acid': ['rna'],
  atp: ['adenosine triphosphate'],
  'adenosine triphosphate': ['atp'],
  mitochondrion: ['mitochondria'],
  mitochondria: ['mitochondrion'],
  golgi: ['golgi apparatus', 'golgi body'],
  er: ['endoplasmic reticulum'],
  'endoplasmic reticulum': ['er'],
  ww1: ['world war i', 'world war 1', 'world war one', 'first world war', 'wwi'],
  wwi: ['world war i', 'world war 1', 'world war one', 'first world war', 'ww1'],
  'world war 1': ['world war i', 'world war one', 'first world war', 'wwi', 'ww1'],
  'world war i': ['world war 1', 'world war one', 'first world war', 'wwi', 'ww1'],
  'world war one': ['world war i', 'world war 1', 'first world war', 'wwi', 'ww1'],
  'first world war': ['world war i', 'world war 1', 'world war one', 'wwi', 'ww1'],
  ww2: ['world war ii', 'world war 2', 'world war two', 'second world war', 'wwii'],
  wwii: ['world war ii', 'world war 2', 'world war two', 'second world war', 'ww2'],
  'world war 2': ['world war ii', 'world war two', 'second world war', 'wwii', 'ww2'],
  'world war ii': ['world war 2', 'world war two', 'second world war', 'wwii', 'ww2'],
  'world war two': ['world war ii', 'world war 2', 'second world war', 'wwii', 'ww2'],
  'second world war': ['world war ii', 'world war 2', 'world war two', 'wwii', 'ww2'],
  ussr: ['soviet union'],
  'soviet union': ['ussr'],
  un: ['united nation'],
  'united nation': ['un'],
  eu: ['european union'],
  'european union': ['eu'],
  nato: ['north atlantic treaty organization'],
  'north atlantic treaty organization': ['nato'],
};

const STOP_ARTICLE_SET = new Set(['the', 'a', 'an', 'of']);

function stripStopArticles(norm: string): string {
  return norm
    .split(' ')
    .filter((w) => w && !STOP_ARTICLE_SET.has(w))
    .join(' ');
}

function findUniversalEquivalentMatch(guessSing: string, entries: AnswerEntry[]): AnswerEntry | null {
  const eqTargets = UNIVERSAL_EQUIVALENTS[guessSing];
  if (!eqTargets) return null;
  for (const entry of entries) {
    const candidates = [entry.text, ...(entry.aliases || [])];
    for (const cand of candidates) {
      const targetSing = normalizeGuess(cand, true);
      if (eqTargets.includes(targetSing)) {
        return entry;
      }
    }
  }
  return null;
}

function matchMultiWordWordsFuzzy(guessSing: string, targetSing: string): number {
  if (/\d/.test(guessSing) || /\d/.test(targetSing)) return 99;
  const guessWords = guessSing.split(' ');
  const targetWords = targetSing.split(' ');
  if (guessWords.length < 2 || guessWords.length !== targetWords.length) return 99;

  let diffWords = 0;
  let totalEdits = 0;
  for (let i = 0; i < guessWords.length; i += 1) {
    const gw = guessWords[i];
    const tw = targetWords[i];
    if (gw === tw) continue;
    if (gw.length <= 3 || tw.length <= 3) return 99;
    const minLen = Math.min(gw.length, tw.length);
    if (minLen <= 5 && gw[0] !== tw[0]) return 99;
    const d = damerauLevenshtein(gw, tw);
    if (d > 1) return 99;
    diffWords += 1;
    totalEdits += d;
  }
  const maxEdits = guessWords.length >= 3 ? 3 : 2;
  return diffWords > 0 && diffWords <= 2 && totalEdits <= maxEdits ? totalEdits : 99;
}

export interface PufferMatchResult {
  status: 'hit' | 'duplicate' | 'miss';
  entry: AnswerEntry | null;
  matchKind: 'none' | 'exact' | 'alias' | 'fuzzy';
  canonical: string;
  distance: number;
}

/**
 * Matches a guess in Puffer Party hot-potato mode:
 * Checks Exact -> Alias -> Token-Sort -> Length-Hardened Fuzzy across ALL answers first
 * (including already-used words so used answers return `'duplicate'` instead of fuzzy-matching
 * a neighbor), and strictly guards 4-letter words to adjacent transpositions only.
 */
export function matchPufferGuess(
  rawGuess: string,
  allAnswers: AnswerEntry[],
  usedCanonicals: ReadonlySet<string>,
  strict = false
): PufferMatchResult {
  const guessExact = normalizeGuess(rawGuess, false);
  const guessSing = normalizeGuess(rawGuess, true);
  if (!guessSing) {
    return { status: 'miss', entry: null, matchKind: 'none', canonical: '', distance: 99 };
  }

  // Pass 1a: Exact primary matches across all answers
  for (const entry of allAnswers) {
    const canon = normalizeGuess(entry.text, true);
    if (!canon) continue;
    const targetExact = normalizeGuess(entry.text, false);
    if (guessExact === targetExact || guessSing === canon) {
      return {
        status: usedCanonicals.has(canon) ? 'duplicate' : 'hit',
        entry,
        matchKind: 'exact',
        canonical: canon,
        distance: 0,
      };
    }
  }

  // Pass 1b: Exact alias matches across all answers
  for (const entry of allAnswers) {
    if (!entry.aliases?.length) continue;
    const canon = normalizeGuess(entry.text, true);
    if (!canon) continue;
    for (const alias of entry.aliases) {
      const aliasExact = normalizeGuess(alias, false);
      const aliasSing = normalizeGuess(alias, true);
      if (aliasSing && (guessExact === aliasExact || guessSing === aliasSing)) {
        return {
          status: usedCanonicals.has(canon) ? 'duplicate' : 'hit',
          entry,
          matchKind: 'alias',
          canonical: canon,
          distance: 0,
        };
      }
    }
  }

  if (!strict) {
    const eqEntry = findUniversalEquivalentMatch(guessSing, allAnswers);
    if (eqEntry) {
      const canon = normalizeGuess(eqEntry.text, true);
      if (canon) {
        return {
          status: usedCanonicals.has(canon) ? 'duplicate' : 'hit',
          entry: eqEntry,
          matchKind: 'fuzzy',
          canonical: canon,
          distance: 0,
        };
      }
    }
  }

  if (strict || guessSing.length <= 3) {
    return { status: 'miss', entry: null, matchKind: 'none', canonical: guessSing, distance: 99 };
  }

  // Pass 2: Multi-word token-sort equivalence across all answers
  if (guessSing.includes(' ')) {
    const guessSorted = tokenSortKey(guessSing);
    for (const entry of allAnswers) {
      const canon = normalizeGuess(entry.text, true);
      if (!canon) continue;
      const candidates = [entry.text, ...(entry.aliases || [])];
      for (const cand of candidates) {
        const targetSing = normalizeGuess(cand, true);
        if (targetSing.includes(' ') && tokenSortKey(targetSing) === guessSorted) {
          return {
            status: usedCanonicals.has(canon) ? 'duplicate' : 'hit',
            entry,
            matchKind: 'fuzzy',
            canonical: canon,
            distance: 1,
          };
        }
      }
    }
  }

  // Pass 3: 4-letter & non-Latin hardened Damerau-Levenshtein + Phonetic matching
  const isNonLatin = /[^\u0000-\u024f]/.test(guessSing);
  if (isNonLatin && guessSing.length < 5) {
    return { status: 'miss', entry: null, matchKind: 'none', canonical: guessSing, distance: 99 };
  }
  const guessPhonetic = isNonLatin ? '' : phoneticKey(guessSing);
  const guessSortedChars = guessSing.split('').sort().join('');
  let bestEntry: AnswerEntry | null = null;
  let bestCanon = '';
  let bestDist = 99;
  let bestUnused = false;

  for (const entry of allAnswers) {
    const canon = normalizeGuess(entry.text, true);
    if (!canon) continue;
    const entryUnused = !usedCanonicals.has(canon);
    const candidates = [entry.text, ...(entry.aliases || [])];

    for (const cand of candidates) {
      const target = normalizeGuess(cand, true);
      if (!target || target.length <= 3) continue;
      const targetNonLatin = /[^\u0000-\u024f]/.test(target);
      if (isNonLatin !== targetNonLatin) continue;

      if (/\d/.test(guessSing) || /\d/.test(target)) {
        if (guessSing.replace(/\D+/g, '') !== target.replace(/\D+/g, '')) continue;
      }

      const maxLen = Math.max(guessSing.length, target.length);
      const minLen = Math.min(guessSing.length, target.length);
      let dist = 99;

      if (isNonLatin) {
        if (minLen < 5 || Math.abs(guessSing.length - target.length) > 1) continue;
        if (guessSing[0] !== target[0]) continue;
        dist = damerauLevenshtein(guessSing, target);
        if (dist !== 1) continue;
      } else if (guessSing.length === 4 || target.length === 4) {
        // Strict 4-letter guard: only 4<->4 adjacent transposition (identical multiset)
        if (guessSing.length !== 4 || target.length !== 4) continue;
        if (guessSortedChars !== target.split('').sort().join('')) continue;
        dist = damerauLevenshtein(guessSing, target);
        if (dist !== 1) continue;
      } else {
        const maxAllowed = minLen >= 7 || (maxLen >= 7 && minLen >= 6) ? 2 : 1;
        if (Math.abs(guessSing.length - target.length) > maxAllowed) continue;

        dist = damerauLevenshtein(guessSing, target);
        if (dist > maxAllowed) continue;

        const sameInitial = guessSing[0] === target[0];
        const samePhone = guessPhonetic.length >= 3 && guessPhonetic === phoneticKey(target);
        const isAnagram = sameLetterMultiset(guessSing, target);

        if (maxAllowed === 1) {
          if (!sameInitial && !samePhone && !isAnagram) continue;
        } else if (dist === 2) {
          if (!sameInitial && !samePhone && !isAnagram) continue;
        }
      }

      if (dist < bestDist || (dist === bestDist && entryUnused && !bestUnused)) {
        bestDist = dist;
        bestEntry = entry;
        bestCanon = canon;
        bestUnused = entryUnused;
      }
    }
  }

  if (bestEntry) {
    return {
      status: usedCanonicals.has(bestCanon) ? 'duplicate' : 'hit',
      entry: bestEntry,
      matchKind: 'fuzzy',
      canonical: bestCanon,
      distance: bestDist,
    };
  }

  return { status: 'miss', entry: null, matchKind: 'none', canonical: guessSing, distance: 99 };
}

export function matchGuessAgainstAnswers(
  rawGuess: string,
  answers: AnswerEntry[],
  mode: MatchMode = 'smart'
): MatchOutcome {
  if (mode === 'puffer') {
    const res = matchPufferGuess(rawGuess, answers, new Set(), false);
    return {
      matched: res.status === 'hit',
      entry: res.entry,
      matchKind: res.matchKind,
      distance: res.distance,
    };
  }
  const guessExact = normalizeGuess(rawGuess, false);
  const guessSing = normalizeGuess(rawGuess, true);
  if (!guessSing) {
    return { matched: false, entry: null, matchKind: 'none', distance: 99 };
  }

  // Stage 1 & 2: Exact or Alias match (zero false-positives)
  for (const entry of answers) {
    const targetExact = normalizeGuess(entry.text, false);
    const targetSing = normalizeGuess(entry.text, true);
    if (guessExact === targetExact || guessSing === targetSing) {
      return {
        matched: true,
        entry,
        matchKind: 'exact',
        distance: 0,
      };
    }
    if (entry.aliases?.length) {
      for (const alias of entry.aliases) {
        const aliasExact = normalizeGuess(alias, false);
        const aliasSing = normalizeGuess(alias, true);
        if (aliasSing && (guessExact === aliasExact || guessSing === aliasSing)) {
          return {
            matched: true,
            entry,
            matchKind: 'alias',
            distance: 0,
          };
        }
      }
    }
  }

  if (mode === 'strict') {
    return { matched: false, entry: null, matchKind: 'none', distance: 99, closeness: 0 };
  }

  // Stage 2.5: Universal abbreviations & core-noun equivalence (smart mode only)
  const eqEntry = findUniversalEquivalentMatch(guessSing, answers);
  if (eqEntry) {
    return { matched: true, entry: eqEntry, matchKind: 'fuzzy', distance: 0 };
  }

  // Stage 3: Multi-word token-sort, stop-article trim & modifier+core-noun match
  const guessSorted = tokenSortKey(guessSing);
  const guessNoStop = stripStopArticles(guessSing);
  const guessWords = guessSing.split(' ');
  if (guessSing.includes(' ')) {
    for (const entry of answers) {
      const candidates = [entry.text, ...(entry.aliases || [])];
      for (const cand of candidates) {
        const targetSing = normalizeGuess(cand, true);
        if (!targetSing) continue;
        if (targetSing.includes(' ') && tokenSortKey(targetSing) === guessSorted) {
          return { matched: true, entry, matchKind: 'fuzzy', distance: 1 };
        }
        const targetNoStop = stripStopArticles(targetSing);
        if (guessNoStop.length >= 6 && guessNoStop === targetNoStop) {
          return { matched: true, entry, matchKind: 'fuzzy', distance: 1 };
        }
        if (
          guessWords.length >= 2 &&
          guessWords.length <= 3 &&
          targetSing.length >= 5 &&
          !targetSing.includes(' ') &&
          !/\d/.test(guessSing) &&
          (guessWords[guessWords.length - 1] === targetSing || guessWords[0] === targetSing)
        ) {
          return { matched: true, entry, matchKind: 'fuzzy', distance: 1 };
        }
      }
    }
  }

  // Stage 4: Length-gated Damerau-Levenshtein + Phonetic Skeleton
  // <= 3 chars: exact or explicit alias/universal equivalent only
  if (guessSing.length <= 3) {
    return { matched: false, entry: null, matchKind: 'none', distance: 99, closeness: 0 };
  }

  const isNonLatin = /[^\u0000-\u024f]/.test(guessSing);
  if (isNonLatin && guessSing.length < 5) {
    return { matched: false, entry: null, matchKind: 'none', distance: 99, closeness: 0 };
  }

  const guessPhonetic = isNonLatin ? '' : phoneticKey(guessSing);
  let bestEntry: AnswerEntry | null = null;
  let bestDist = 99;
  let bestCloseness = 0;

  for (const entry of answers) {
    const candidates = [entry.text, ...(entry.aliases || [])];
    for (const cand of candidates) {
      const target = normalizeGuess(cand, true);
      if (!target || target.length <= 3) continue;
      const targetNonLatin = /[^\u0000-\u024f]/.test(target);
      if (isNonLatin !== targetNonLatin) continue;

      if (!isNonLatin && Math.abs(guessSing.length - target.length) <= 4) {
        const rawDist = damerauLevenshtein(guessSing, target);
        const sim = Math.max(0, 1 - rawDist / Math.max(guessSing.length, target.length));
        if (sim > bestCloseness) bestCloseness = sim;
      }

      if (!isNonLatin && guessSing.includes(' ') && target.includes(' ')) {
        const multiDist = matchMultiWordWordsFuzzy(guessSing, target);
        if (multiDist < bestDist) {
          bestDist = multiDist;
          bestEntry = entry;
          continue;
        }
      }

      if (isNonLatin) {
        if (Math.min(guessSing.length, target.length) < 5) continue;
        if (Math.abs(guessSing.length - target.length) > 1 || guessSing[0] !== target[0]) continue;
        const d = damerauLevenshtein(guessSing, target);
        if (d === 1 && d < bestDist) {
          bestDist = d;
          bestEntry = entry;
        }
        continue;
      }

      const maxLen = Math.max(guessSing.length, target.length);
      const minLen = Math.min(guessSing.length, target.length);
      const maxAllowed = minLen >= 7 || (maxLen >= 7 && minLen >= 6) ? 2 : 1;

      if (Math.abs(guessSing.length - target.length) > maxAllowed) continue;

      const dist = damerauLevenshtein(guessSing, target);
      if (dist > maxAllowed) continue;

      // Guard numeric suffixes at any edit distance (e.g. "iphone 14" vs "iphone 16", "world war 1" vs "world war 2")
      if (/\d/.test(guessSing) || /\d/.test(target)) {
        const gNums = guessSing.replace(/\D+/g, '');
        const tNums = target.replace(/\D+/g, '');
        if (gNums !== tNums) continue;
      }

      // For distance === 2 on 7+ char words, require shared initial letter, phonetic skeleton, or anagram
      if (dist === 2) {
        const sameInitial = guessSing[0] === target[0];
        const samePhone = guessPhonetic.length >= 3 && guessPhonetic === phoneticKey(target);
        const isAnagram = sameLetterMultiset(guessSing, target);
        if (!sameInitial && !samePhone && !isAnagram) continue;
      }

      if (dist < bestDist) {
        bestDist = dist;
        bestEntry = entry;
      }
    }
  }

  if (bestEntry) {
    return {
      matched: true,
      entry: bestEntry,
      matchKind: 'fuzzy',
      distance: bestDist,
    };
  }

  return {
    matched: false,
    entry: null,
    matchKind: 'none',
    distance: 99,
    closeness: Number(bestCloseness.toFixed(2)),
  };
}

const TIER_ALIASES: Record<string, RarityTier> = {
  plankton: 'plankton',
  common: 'plankton',
  '10': 'plankton',
  '1': 'plankton',
  'too clever': 'too_clever',
  tooclever: 'too_clever',
  too_clever: 'too_clever',
  clever: 'too_clever',
  krill: 'too_clever',
  '15': 'too_clever',
  '2': 'too_clever',
  schooler: 'schooler',
  medium: 'schooler',
  uncommon: 'schooler',
  reef: 'schooler',
  '30': 'schooler',
  '3': 'schooler',
  rare: 'rare',
  '60': 'rare',
  '4': 'rare',
  'deep cut': 'deep_cut',
  deepcut: 'deep_cut',
  deep_cut: 'deep_cut',
  deep: 'deep_cut',
  epic: 'deep_cut',
  '90': 'deep_cut',
  '5': 'deep_cut',
  'one in a krillion': 'krillion',
  krillion: 'krillion',
  legendary: 'krillion',
  '120': 'krillion',
  '6': 'krillion',
};

export function parseTierToken(raw?: string): RarityTier | null {
  if (!raw) return null;
  const clean = raw.trim().toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ');
  return TIER_ALIASES[clean] || TIER_ALIASES[clean.replace(/\s+/g, '_')] || null;
}

/**
 * Parses creator bulk-pasted lines:
 * Supports:
 * - "Pepperoni, plankton" (everythingle.com style)
 * - "Kyoto Ramen | krillion | Our rainy 2am anniversary dinner! | ramen;kyoto"
 * - Plain lines (auto-graded smoothly across the 6 tiers from top=common to bottom=krillion)
 */
export function parseBulkAnswers(rawBlock: string): AnswerEntry[] {
  const lines = String(rawBlock || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

  if (!lines.length) return [];

  const parsed: Array<{ text: string; explicitTier: RarityTier | null; note?: string; aliases?: string[] }> = [];
  const seen = new Set<string>();

  for (const rawLine of lines) {
    if (rawLine.startsWith('```')) continue;
    const normalizedPipes = rawLine.replace(/｜/g, '|');
    if (/^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/.test(normalizedPipes)) continue;
    const line = normalizedPipes.replace(/^(?:[-*•]\s+|\d{1,3}[.)]\s+)/, '').trim();
    if (!line) continue;
    let text = line;
    let explicitTier: RarityTier | null = null;
    let note: string | undefined;
    let aliases: string[] | undefined;

    if (line.includes('|')) {
      const trimmedPipeLine = line.replace(/^\|+|\|+$/g, '').trim();
      if (!trimmedPipeLine) continue;
      const parts = trimmedPipeLine.split('|').map((p) => p.trim());
      if (
        parts.length >= 2 &&
        /^(?:answer|word|item|term|entry)$/i.test(parts[0]) &&
        /^(?:tier|rarity|rank|level|category)$/i.test(parts[1])
      ) {
        continue;
      }
      text = parts[0] || '';
      explicitTier = parseTierToken(parts[1]);
      if (parts[2]) note = parts[2].slice(0, 60);
      if (parts[3]) {
        aliases = parts[3]
          .split(/[;,]/)
          .map((a) => a.trim())
          .filter(Boolean);
      }
    } else if (line.includes(',')) {
      const lastComma = line.lastIndexOf(',');
      const left = line.slice(0, lastComma).trim();
      const right = line.slice(lastComma + 1).trim();
      const maybeTier = parseTierToken(right);
      if (maybeTier && left) {
        text = left;
        explicitTier = maybeTier;
      }
    }

    text = text.trim().slice(0, 64);
    if (!text) continue;
    const key = normalizeGuess(text, true);
    if (!key || seen.has(key)) continue;
    seen.add(key);

    parsed.push({ text, explicitTier, note, aliases });
  }

  const total = parsed.length;
  return parsed.map((item, idx) => {
    if (item.explicitTier) {
      return {
        text: item.text,
        tier: item.explicitTier,
        ...(item.note ? { note: item.note } : {}),
        ...(item.aliases?.length ? { aliases: item.aliases } : {}),
      };
    }
    // Smooth rarity curve if user only pasted raw words (first words = common, last words = rarest)
    let autoTier: RarityTier = 'schooler';
    if (total <= 3) {
      const mini: RarityTier[] = ['krillion', 'deep_cut', 'rare'];
      autoTier = mini[idx] || 'schooler';
    } else {
      const ratio = idx / Math.max(1, total - 1);
      const tierIdx = Math.min(TIER_ORDER.length - 1, Math.floor(ratio * TIER_ORDER.length));
      autoTier = TIER_ORDER[tierIdx];
    }
    return {
      text: item.text,
      tier: autoTier,
      ...(item.note ? { note: item.note } : {}),
      ...(item.aliases?.length ? { aliases: item.aliases } : {}),
    };
  });
}

export function serializeAnswersToBulk(answers: AnswerEntry[]): string {
  return answers
    .map((a) => {
      if (a.note || (a.aliases && a.aliases.length > 0)) {
        const aliasPart = a.aliases?.length ? ` | ${a.aliases.join(';')}` : '';
        return `${a.text} | ${a.tier} | ${a.note || ''}${aliasPart}`.replace(/\s+\|\s*$/, '');
      }
      return `${a.text} | ${a.tier}`;
    })
    .join('\n');
}

export function buildAiDeckPrompt(promptText: string): string {
  const q = String(promptText || '').trim() || 'Name an inside joke or favorite spot from our group';
  return [
    `Generate 18 creative, ranked answers for the Custom Krillion prompt: "${q}"`,
    '',
    'Output rules (follow strictly):',
    '- Output ONLY plain text lines, one answer per line. No intro, no outro, no numbering, no bullets, no markdown table, no code fences.',
    '- Separate every field with a vertical pipe " | " (NEVER use commas as separators).',
    '- Format: Answer | tier   (or for rare/krillion picks: Answer | tier | short fun note under 60 chars)',
    '- Use ONLY these exact 6 lowercase tier names (3 answers per tier, ordered from most obvious to rarest):',
    '  plankton | too_clever | schooler | rare | deep_cut | krillion',
    '- Keep each answer concise (1-4 words), no duplicate answers.',
    '',
    'Example format:',
    'Pepperoni | plankton',
    'Pineapple | too_clever',
    'Prosciutto | schooler',
    'Hot Honey | rare',
    'Guanciale | deep_cut | Classic Roman cured pork cheek',
    'Squid Ink | krillion | Ultra-rare coastal chef flex',
  ].join('\n');
}
