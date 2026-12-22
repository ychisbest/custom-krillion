import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import {
  formatPromptPoolSummary,
  selectSessionPromptIndices,
  type AnswerEntry,
} from '../src/lib/types.ts';
import { createBlankDiveConfig, WORD_PACKS, SCENARIO_TEMPLATES, REEL_PRESETS } from '../src/data/packs.ts';
import { PUFFER_PACKS, diveConfigToPufferPacks } from '../src/data/pufferPacks.ts';
import { VERTICAL_DECK_LIST, getVerticalDeck } from '../src/data/verticalDecks.ts';
import { renderDynamicOgPng, renderPufferOgPng } from '../worker/ogPng.ts';
import {
  decodeDiveFallbackPayload,
  deriveAutoDiveTitle,
  describeIncompletePrompt,
  encodeDiveFallbackPayload,
  MAX_DIVE_CONFIG_JSON_CHARS,
  MAX_DIVE_PROMPTS,
  MAX_DIVE_RAW_BODY_CHARS,
  normalizeImportedDiveJson,
  partitionPromptsForPublish,
} from '../src/lib/codec.ts';
import {
  buildAiDeckPrompt,
  damerauLevenshtein,
  matchGuessAgainstAnswers,
  matchPufferGuess,
  normalizeGuess,
  parseBulkAnswers,
  serializeAnswersToBulk,
} from '../src/lib/matcher.ts';
import { containsBlockedContent } from '../src/lib/moderation.ts';
import { escapeCsvCell, formatScoresCsv } from '../src/lib/csvExport.ts';
import {
  computeKeyboardScrollDelta,
  computeMobileKeyboardSnapshot,
} from '../src/lib/mobileKeyboard.ts';
import {
  PUFFER_BUDDIES,
  WS_RECONNECT_DELAYS_MS,
  addBotToRoom,
  advanceAfterExplosion,
  applyHostOverride,
  beginTurnFromCountdown,
  computeNextPufferAlarmMs,
  computeRateLimitShardName,
  computeRingLayout,
  computeWsReconnectDelayMs,
  createHiddenFuse,
  createPufferRoomState,
  evaluateRateLimitRules,
  getMatchmakerCoordinatorName,
  isReservedInternalDoName,
  isTerminalWsCloseCode,
  normalizeMatchmakerQueueKey,
  planBlitzBots,
  planBotTurn,
  pruneDisconnectedHumans,
  pruneExpiredRateLimitBuckets,
  resetRoomForMatch,
  resolveFuseExplosion,
  sanitizePufferBuddy,
  submitTurnGuess,
  syncFuseDangerStage,
  toPublicRoomSnapshot,
  vetoPlayedWord,
  type RateLimitBucketState,
} from '../src/lib/pufferEngine.ts';
import { diveConfigToReelScript } from '../src/lib/reelBuilder.ts';
import { computeMetersForTier, getDepthMilestone } from '../src/lib/types.ts';
import { buildCrownPromptState, buildQuickTrapSuggestions } from '../src/lib/viralHelpers.ts';
import {
  buildDefaultRemixTitle,
  extractDirtyShortCode,
  shouldAttachLineageAsParent,
} from '../src/lib/shareHelpers.ts';
import {
  classifyRouteGroup,
  classifyTrafficSource,
  isValidEventName,
  normalizeAnalyticsPath,
  sanitizeEventProps,
  sanitizeSessionId,
} from '../src/lib/analyticsCore.ts';
import {
  aggregateRawAnalyticsRows,
  createAnalyticsDayAccumulator,
  formatUtcDay,
  listUtcDaysInRange,
  mergeDayRollups,
  nextUtcDay,
  type RawAnalyticsRow,
} from '../src/lib/analyticsSummary.ts';

console.log('Running CustomKrillion core engine tests...');

// 1. Normalization & article/plural/UK-US checks
assert.equal(normalizeGuess('  The Favourite Colours! '), 'favorite color');
assert.equal(normalizeGuess('A Bugs Life'), 'bug life');
assert.equal(damerauLevenshtein('barista', 'barisat'), 1);

// 2. Famous YouTube 520k-view "Bartisas -> Barista" Smart Autocorrect test
const cafePack = WORD_PACKS.find((p) => p.id === 'coffee-shop-jobs')!;
assert.ok(cafePack, 'coffee-shop-jobs pack exists');

const bartisasRes = matchGuessAgainstAnswers('bartisas', cafePack.answers, 'smart');
assert.equal(bartisasRes.matched, true, 'bartisas should fuzzy-match Barista in smart mode');
assert.equal(bartisasRes.entry?.text, 'Barista');
assert.equal(bartisasRes.matchKind, 'fuzzy');

const strictRes = matchGuessAgainstAnswers('bartisas', cafePack.answers, 'strict');
assert.equal(strictRes.matched, false, 'bartisas must NOT match in strict mode');

// 3. Short words (<=3 chars) must NEVER false-positive fuzzy match
const shortAnswers = [{ text: 'Cat', tier: 'plankton' as const }, { text: 'Tea', tier: 'plankton' as const }];
assert.equal(matchGuessAgainstAnswers('car', shortAnswers, 'smart').matched, false);
assert.equal(matchGuessAgainstAnswers('ten', shortAnswers, 'smart').matched, false);
assert.equal(matchGuessAgainstAnswers('the cat', shortAnswers, 'smart').matched, true);

// 4. Alias & accent matching
const galaoRes = matchGuessAgainstAnswers('Galão', cafePack.answers, 'smart');
assert.equal(galaoRes.matched, true);
assert.equal(galaoRes.entry?.tier, 'deep_cut');

const pslRes = matchGuessAgainstAnswers('psl', cafePack.answers, 'smart');
assert.equal(pslRes.matched, true);
assert.equal(pslRes.entry?.text, 'Pumpkin Spice Latte');

// 5. Bulk paste parser (everythingle.com format + Answer Note format + plain auto-grade)
const bulk = parseBulkAnswers(`
Pepperoni, plankton
Pineapple, too clever
Kyoto Ramen | krillion | Our rainy 2am anniversary spot! | ramen;kyoto
Guanciale | deep_cut
`);
assert.equal(bulk.length, 4);
assert.equal(bulk[0].tier, 'plankton');
assert.equal(bulk[1].tier, 'too_clever');
assert.equal(bulk[2].tier, 'krillion');
assert.equal(bulk[2].note, 'Our rainy 2am anniversary spot!');
assert.deepEqual(bulk[2].aliases, ['ramen', 'kyoto']);

// 6. GitHub Lionel-Messi-10/deep-dive JSON compatibility
const imported = normalizeImportedDiveJson({
  title: 'My Deep Dive JSON',
  questions: [
    {
      question: 'Name a planet',
      answers: [
        { word: 'Earth', points: 10 },
        { word: 'Kepler-22b', points: 120, description: '600 light years away' },
      ],
    },
  ],
});
assert.ok(imported);
assert.equal(imported.prompts[0].answers[0].tier, 'plankton');
assert.equal(imported.prompts[0].answers[1].tier, 'krillion');
assert.equal(imported.prompts[0].answers[1].note, '600 light years away');

// 7. Fallback hash codec roundtrip
const encoded = encodeDiveFallbackPayload(SCENARIO_TEMPLATES[0].config);
const decoded = decodeDiveFallbackPayload(encoded);
assert.ok(decoded);
assert.equal(decoded.title, SCENARIO_TEMPLATES[0].config.title);
assert.equal(decoded.gift?.enabled, true);

// 8. Verify all 15 built-in packs and depth milestones
assert.equal(WORD_PACKS.length, 15, 'Should contain all 15 pre-graded packs');
for (const pack of WORD_PACKS) {
  assert.ok(pack.answers.length >= 20, `Pack ${pack.id} has >=20 graded answers`);
  assert.ok(pack.answers.some((a) => a.tier === 'krillion'), `Pack ${pack.id} has krillion tier`);
}
assert.equal(REEL_PRESETS.length, 3);
assert.equal(computeMetersForTier('krillion', 7) * 7 >= 10900, true);
assert.equal(getDepthMilestone(3850).zone, 'THE ABYSSAL ZONE');
assert.equal(getDepthMilestone(10920).zone, 'CHALLENGER DEEP');

// 9. Behavioral analytics helpers (normalization, route grouping, PII guardrails)
assert.equal(normalizeAnalyticsPath('/d/K7m9P2/?editToken=secret'), '/d/:code/');
assert.equal(normalizeAnalyticsPath('/prompts'), '/prompts/');
assert.equal(normalizeAnalyticsPath('/templates/birthday-gift/'), '/templates/birthday-gift/');
assert.equal(classifyRouteGroup('/'), 'home');
assert.equal(classifyRouteGroup('/d/abc123/'), 'shared_dive');
assert.equal(classifyRouteGroup('/prompts/'), 'prompts');
assert.equal(classifyRouteGroup('/reel-studio/'), 'reel_studio');
assert.equal(classifyRouteGroup('/friends/'), 'friends');
assert.equal(classifyRouteGroup('/discord/'), 'discord');
assert.equal(classifyRouteGroup('/templates/'), 'template');
assert.equal(classifyRouteGroup('/templates/classroom/'), 'template');
assert.equal(classifyRouteGroup('/templates/canva-template/'), 'template');
assert.equal(classifyRouteGroup('/templates/year-in-review/'), 'template');
assert.equal(classifyRouteGroup('/medical-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/sports-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/geography-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/minecraft-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/mun-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/law-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/ap-gov-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/science-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/biology-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/history-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/apush-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/chemistry-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/pokemon-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/marvel-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/music-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/movie-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/nfl-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/about/'), 'legal');
assert.equal(classifyRouteGroup('/changelog/'), 'legal');
assert.equal(classifyRouteGroup('/contact/'), 'legal');
assert.equal(classifyRouteGroup('/privacy-policy/'), 'legal');
assert.equal(classifyRouteGroup('/terms/'), 'legal');
assert.equal(classifyRouteGroup('/guides/'), 'guide');
assert.equal(classifyRouteGroup('/guides/how-to-design-rarity-word-games/'), 'guide');

// 10. Curated vertical decks structure & domain matcher checks
assert.equal(VERTICAL_DECK_LIST.length, 18);
for (const deck of VERTICAL_DECK_LIST) {
  assert.equal(deck.dive.prompts.length, 5, `${deck.id} must have 5 prompts`);
  for (const prompt of deck.dive.prompts) {
    assert.ok(prompt.answers.length >= 35, `${deck.id}/${prompt.id} must have >=35 answers`);
    assert.ok(prompt.answers.some((a) => a.tier === 'krillion'), `${deck.id}/${prompt.id} must have krillion tier`);
    for (const ans of prompt.answers) {
      if (ans.note) {
        assert.ok(ans.note.length <= 60, `${deck.id}/${prompt.id}/${ans.text} note > 60 chars`);
      }
    }
  }
}

const medDeck = getVerticalDeck('medical-krillion')!;
assert.equal(matchGuessAgainstAnswers('stapes', medDeck.dive.prompts[0].answers, 'smart').entry?.tier, 'krillion');
assert.equal(matchGuessAgainstAnswers('ent', medDeck.dive.prompts[3].answers, 'smart').entry?.text, 'Otolaryngology');

const sptDeck = getVerticalDeck('sports-krillion')!;
assert.equal(matchGuessAgainstAnswers('mijain lopez', sptDeck.dive.prompts[1].answers, 'smart').entry?.tier, 'deep_cut');
assert.equal(matchGuessAgainstAnswers('mcg', sptDeck.dive.prompts[2].answers, 'smart').entry?.text, 'Melbourne Cricket Ground');

const geoDeck = getVerticalDeck('geography-krillion')!;
assert.equal(matchGuessAgainstAnswers('ngerulmud', geoDeck.dive.prompts[1].answers, 'smart').entry?.tier, 'krillion');

const mcDeck = getVerticalDeck('minecraft-krillion')!;
assert.equal(matchGuessAgainstAnswers('mooshroom', mcDeck.dive.prompts[0].answers, 'smart').entry?.tier, 'krillion');
assert.equal(matchGuessAgainstAnswers('notch apple', mcDeck.dive.prompts[4].answers, 'smart').entry?.text, 'Enchanted Golden Apple');

const munDeck = getVerticalDeck('mun-krillion')!;
assert.equal(matchGuessAgainstAnswers('unsc', munDeck.dive.prompts[0].answers, 'smart').entry?.tier, 'plankton');
assert.equal(matchGuessAgainstAnswers('upu', munDeck.dive.prompts[0].answers, 'smart').entry?.tier, 'krillion');
assert.equal(matchGuessAgainstAnswers('dilatory', munDeck.dive.prompts[3].answers, 'smart').entry?.tier, 'krillion');

const lawDeck = getVerticalDeck('law-krillion')!;
assert.equal(matchGuessAgainstAnswers('eggshell skull rule', lawDeck.dive.prompts[0].answers, 'smart').entry?.tier, 'krillion');
assert.equal(matchGuessAgainstAnswers('palsgraf', lawDeck.dive.prompts[1].answers, 'smart').entry?.text, 'Palsgraf v. Long Island Railroad');
assert.equal(matchGuessAgainstAnswers('heart of atlanta', lawDeck.dive.prompts[1].answers, 'smart').entry?.text, 'Heart of Atlanta Motel v. United States');
assert.equal(matchGuessAgainstAnswers('lopez', lawDeck.dive.prompts[1].answers, 'smart').entry?.text, 'United States v. Lopez');
assert.equal(matchGuessAgainstAnswers('coram nobis', lawDeck.dive.prompts[2].answers, 'smart').entry?.tier, 'krillion');
assert.equal(matchGuessAgainstAnswers('rap', lawDeck.dive.prompts[4].answers, 'smart').entry?.text, 'Rule Against Perpetuities');

const apushDeck = getVerticalDeck('apush-krillion')!;
assert.equal(matchGuessAgainstAnswers('wade davis bill', apushDeck.dive.prompts[0].answers, 'smart').entry?.tier, 'krillion');
assert.equal(matchGuessAgainstAnswers('fdr', apushDeck.dive.prompts[4].answers, 'smart').entry?.text, 'Franklin D. Roosevelt');

const chemDeck = getVerticalDeck('chemistry-krillion')!;
assert.equal(matchGuessAgainstAnswers('dy', chemDeck.dive.prompts[0].answers, 'smart').entry?.tier, 'krillion');
assert.equal(matchGuessAgainstAnswers('h2so4', chemDeck.dive.prompts[1].answers, 'smart').entry?.text, 'Sulfuric Acid');
assert.equal(matchGuessAgainstAnswers('schlenk', chemDeck.dive.prompts[3].answers, 'smart').entry?.tier, 'krillion');

const pokeDeck = getVerticalDeck('pokemon-krillion')!;
assert.equal(matchGuessAgainstAnswers('alomomola', pokeDeck.dive.prompts[0].answers, 'smart').entry?.tier, 'krillion');
assert.equal(matchGuessAgainstAnswers('pokeball', pokeDeck.dive.prompts[4].answers, 'smart').entry?.text, 'Poké Ball');

const marvelDeck = getVerticalDeck('marvel-krillion')!;
assert.equal(matchGuessAgainstAnswers('spidey', marvelDeck.dive.prompts[0].answers, 'smart').entry?.text, 'Spider-Man');
assert.equal(matchGuessAgainstAnswers('doop', marvelDeck.dive.prompts[0].answers, 'smart').entry?.tier, 'krillion');
assert.equal(matchGuessAgainstAnswers('paste-pot pete', marvelDeck.dive.prompts[1].answers, 'smart').entry?.tier, 'krillion');
assert.equal(matchGuessAgainstAnswers('mjolnir', marvelDeck.dive.prompts[2].answers, 'smart').entry?.text, 'Mjolnir');
assert.equal(matchGuessAgainstAnswers('616', marvelDeck.dive.prompts[4].answers, 'smart').entry?.text, 'Earth-616');

const musicDeck = getVerticalDeck('music-krillion')!;
assert.equal(matchGuessAgainstAnswers('808', musicDeck.dive.prompts[4].answers, 'smart').entry?.text, 'TR-808');
assert.equal(matchGuessAgainstAnswers('hocket', musicDeck.dive.prompts[2].answers, 'smart').entry?.tier, 'krillion');

const movieDeck = getVerticalDeck('movie-krillion')!;
assert.equal(matchGuessAgainstAnswers('eeaao', movieDeck.dive.prompts[0].answers, 'smart').entry?.text, 'Everything Everywhere All at Once');
assert.equal(matchGuessAgainstAnswers('ozu', movieDeck.dive.prompts[1].answers, 'smart').entry?.tier, 'krillion');

const nflDeck = getVerticalDeck('nfl-krillion')!;
assert.equal(matchGuessAgainstAnswers('niners', nflDeck.dive.prompts[0].answers, 'smart').entry?.text, 'San Francisco 49ers');
assert.equal(matchGuessAgainstAnswers('fair catch kick', nflDeck.dive.prompts[3].answers, 'smart').entry?.tier, 'krillion');

const apGovDeck = getVerticalDeck('ap-gov-krillion')!;
assert.equal(matchGuessAgainstAnswers('us v lopez', apGovDeck.dive.prompts[0].answers, 'smart').entry?.text, 'United States v. Lopez');
assert.equal(matchGuessAgainstAnswers('heart of atlanta', apGovDeck.dive.prompts[0].answers, 'smart').entry?.text, 'Heart of Atlanta Motel v. United States');
assert.equal(matchGuessAgainstAnswers('mcdonald', apGovDeck.dive.prompts[0].answers, 'smart').entry?.text, 'McDonald v. Chicago');
const bakerMatch = matchGuessAgainstAnswers('baker v carr', apGovDeck.dive.prompts[0].answers, 'smart');
assert.equal(bakerMatch.entry?.text, 'Baker v. Carr');
assert.ok(bakerMatch.entry?.note?.includes('1962'), 'Baker v. Carr note must cite 1962');
assert.equal(matchGuessAgainstAnswers('fed 10', apGovDeck.dive.prompts[1].answers, 'smart').entry?.text, 'Federalist No. 10');
assert.equal(matchGuessAgainstAnswers('fed no 10', apGovDeck.dive.prompts[1].answers, 'smart').entry?.text, 'Federalist No. 10');
assert.equal(matchGuessAgainstAnswers('fed 39', apGovDeck.dive.prompts[1].answers, 'smart').entry?.text, 'Federalist No. 39');
assert.equal(matchGuessAgainstAnswers('brutus i', apGovDeck.dive.prompts[1].answers, 'smart').entry?.text, 'Brutus No. 1');
assert.equal(matchGuessAgainstAnswers('loabj', apGovDeck.dive.prompts[1].answers, 'smart').entry?.text, 'Letter from a Birmingham Jail');
assert.equal(matchGuessAgainstAnswers('us constitution', apGovDeck.dive.prompts[1].answers, 'smart').entry?.text, 'U.S. Constitution');
assert.equal(matchGuessAgainstAnswers('14th', apGovDeck.dive.prompts[2].answers, 'smart').entry?.text, 'Fourteenth Amendment');

const xmasDeck = getVerticalDeck('christmas-krillion')!;
assert.equal(matchGuessAgainstAnswers('wexford carol', xmasDeck.dive.prompts[0].answers, 'smart').entry?.tier, 'krillion');
assert.equal(matchGuessAgainstAnswers('jolabokaflod', xmasDeck.dive.prompts[3].answers, 'smart').entry?.tier, 'krillion');
assert.equal(classifyRouteGroup('/christmas-krillion/'), 'vertical');
assert.equal(matchGuessAgainstAnswers('pac', apGovDeck.dive.prompts[4].answers, 'smart').entry?.text, 'PAC');
assert.equal(matchGuessAgainstAnswers('super pac', apGovDeck.dive.prompts[4].answers, 'smart').entry?.text, 'Super PAC');

const sciDeck = getVerticalDeck('science-krillion')!;
assert.equal(matchGuessAgainstAnswers('ytterbium', sciDeck.dive.prompts[0].answers, 'smart').entry?.tier, 'krillion');
assert.equal(matchGuessAgainstAnswers('yb', sciDeck.dive.prompts[0].answers, 'smart').entry?.text, 'Ytterbium');
assert.equal(matchGuessAgainstAnswers('hz', sciDeck.dive.prompts[1].answers, 'smart').entry?.text, 'Hertz');
assert.equal(matchGuessAgainstAnswers('barn', sciDeck.dive.prompts[1].answers, 'smart').entry?.tier, 'krillion');
assert.equal(matchGuessAgainstAnswers("noether's theorem", sciDeck.dive.prompts[4].answers, 'smart').entry?.tier, 'krillion');

const bioDeck = getVerticalDeck('biology-krillion')!;
assert.equal(matchGuessAgainstAnswers('dna', bioDeck.dive.prompts[0].answers, 'smart').entry?.text, 'Deoxyribonucleic acid');
assert.equal(matchGuessAgainstAnswers('rubisco', bioDeck.dive.prompts[0].answers, 'smart').entry?.tier, 'krillion');
assert.equal(matchGuessAgainstAnswers('sa node', bioDeck.dive.prompts[1].answers, 'smart').entry?.text, 'Sinoatrial Node');

const histDeck = getVerticalDeck('history-krillion')!;
assert.equal(matchGuessAgainstAnswers('ussr', histDeck.dive.prompts[0].answers, 'smart').entry?.text, 'Soviet Union');
assert.equal(matchGuessAgainstAnswers('treaty versailles', histDeck.dive.prompts[1].answers, 'smart').entry?.text, 'Treaty of Versailles');
assert.equal(matchGuessAgainstAnswers('ww2', histDeck.dive.prompts[2].answers, 'smart').entry?.text, 'World War II');
assert.equal(matchGuessAgainstAnswers('battle of adwa', histDeck.dive.prompts[4].answers, 'smart').entry?.tier, 'krillion');
assert.equal(classifyTrafficSource('', 'TikTok_Bio', 'customkrillion.com'), 'tiktok_bio');
assert.equal(classifyTrafficSource('https://www.reddit.com/r/Krillion/', '', 'customkrillion.com'), 'reddit');
assert.equal(classifyTrafficSource('https://customkrillion.com/prompts/', '', 'www.customkrillion.com'), 'internal');
assert.equal(classifyTrafficSource('', '', 'customkrillion.com'), 'direct');
assert.equal(isValidEventName('dive_round_complete'), true);
assert.equal(isValidEventName('BAD-EVENT!'), false);
assert.equal(sanitizeSessionId('ab!'), 'anon');
assert.equal(sanitizeSessionId('sess_987abc'), 'sess_987abc');

const cleanedProps = sanitizeEventProps({
  round: 1,
  outcome: 'fuzzy',
  email: 'user@example.com',
  userPassword: '123',
  apiToken: 'xyz',
  veryLong: 'x'.repeat(120),
});
assert.equal(cleanedProps.round, 1);
assert.equal(cleanedProps.outcome, 'fuzzy');
assert.equal('email' in cleanedProps, false);
assert.equal('userpassword' in cleanedProps, false);
assert.equal('apitoken' in cleanedProps, false);
assert.equal(String(cleanedProps.verylong).length, 80);

// 11. Viral shortcode path normalization, social channels, and 3-round friends-1v1 preset
assert.equal(normalizeAnalyticsPath('/c'), '/c/');
assert.equal(normalizeAnalyticsPath('/c/K7M9P2/'), '/c/:code/');
assert.equal(classifyRouteGroup('/c/'), 'code_entry');
assert.equal(classifyRouteGroup('/c/k7m9p2/'), 'code_entry');
assert.equal(classifyTrafficSource('https://l.snapchat.com/', '', 'customkrillion.com'), 'snapchat');
assert.equal(classifyTrafficSource('https://wa.me/', '', 'customkrillion.com'), 'whatsapp');
assert.equal(classifyTrafficSource('https://t.me/share', '', 'customkrillion.com'), 'telegram');

const friendsPreset = SCENARIO_TEMPLATES.find((t) => t.id === 'friends-1v1')!;
assert.ok(friendsPreset);
assert.equal(friendsPreset.config.prompts.length, 3, 'friends-1v1 should stay fast at 3 rounds');

// 12. Dynamic pixel PNG OG generator (/og/:code.png)
const ogPng = await renderDynamicOgPng({
  code: 'k7m9p2',
  title: 'Friday Minecraft Challenge https://evil.example.com',
  creator: 'Steve',
  promptCount: 3,
  plays: 42,
  topDepth: 6840,
  playerCount: 11,
});
assert.ok(ogPng instanceof Uint8Array);
assert.deepEqual(
  Array.from(ogPng.subarray(0, 8)),
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'OG PNG must start with PNG magic header'
);
const view = new DataView(ogPng.buffer, ogPng.byteOffset, ogPng.byteLength);
assert.equal(view.getUint32(16), 1200, 'OG PNG width must be 1200');
assert.equal(view.getUint32(20), 630, 'OG PNG height must be 630');

// Locate IDAT chunk and verify zlib decompression size matches 630 * (1 + 1200 * 4)
let offset = 8;
let idatData: Uint8Array | null = null;
let sawIend = false;
while (offset + 8 <= ogPng.length) {
  const len = view.getUint32(offset);
  const type = String.fromCharCode(
    ogPng[offset + 4],
    ogPng[offset + 5],
    ogPng[offset + 6],
    ogPng[offset + 7]
  );
  if (type === 'IDAT') {
    idatData = ogPng.subarray(offset + 8, offset + 8 + len);
  }
  if (type === 'IEND') {
    sawIend = true;
    break;
  }
  offset += 12 + len;
}
assert.ok(idatData && idatData.length > 0, 'OG PNG must contain IDAT chunk');
assert.equal(sawIend, true, 'OG PNG must end with IEND chunk');
const inflated = inflateSync(idatData);
assert.equal(inflated.length, 630 * (1 + 1200 * 4), 'Inflated PNG scanlines must match 1200x630 RGBA');

// 11. Blank starter dive config & draft-only empty round normalization
const blankDeck = createBlankDiveConfig();
assert.equal(blankDeck.title, '');
assert.equal(blankDeck.timerSeconds, 25);
assert.equal(blankDeck.prompts.length, 3);
assert.ok(blankDeck.prompts.every((p) => p.prompt === '' && p.answers.length === 0));
assert.equal(
  normalizeImportedDiveJson(blankDeck),
  null,
  'Strict playback/import normalization must still reject completely empty rounds'
);
const restoredBlankDraft = normalizeImportedDiveJson(blankDeck, { allowEmptyDraft: true });
assert.ok(restoredBlankDraft, 'Draft normalization must preserve blank starter decks');
assert.equal(restoredBlankDraft.title, '');
assert.equal(restoredBlankDraft.prompts.length, 3);
assert.ok(restoredBlankDraft.prompts.every((p) => p.prompt === '' && p.answers.length === 0));

// 12. Server payload limit bump (128KB) & large multi-round config acceptance
assert.equal(MAX_DIVE_PROMPTS, 100);
assert.equal(MAX_DIVE_CONFIG_JSON_CHARS, 262_144);
assert.ok(MAX_DIVE_RAW_BODY_CHARS >= MAX_DIVE_CONFIG_JSON_CHARS);
const largeMultiRoundDeck = {
  title: '22-Round Mega Squad Pack Dive',
  creatorName: 'Squad Host',
  timerSeconds: 25,
  defaultMatchMode: 'smart',
  revealBestAfterRound: true,
  prompts: Array.from({ length: 22 }, (_, idx) => {
    const wp = WORD_PACKS[idx % WORD_PACKS.length];
    return {
      id: `r-${idx + 1}`,
      prompt: wp.prompt,
      matchMode: 'smart',
      answers: wp.answers,
    };
  }),
};
const totalLargeAnswers = largeMultiRoundDeck.prompts.reduce((sum, p) => sum + p.answers.length, 0);
assert.ok(totalLargeAnswers >= 250, `Expected >=250 answers, got ${totalLargeAnswers}`);
const normalizedLarge = normalizeImportedDiveJson(largeMultiRoundDeck);
assert.ok(normalizedLarge);
const largeJson = JSON.stringify(normalizedLarge);
assert.ok(
  largeJson.length > 32_768 && largeJson.length < MAX_DIVE_CONFIG_JSON_CHARS,
  `Expected large deck JSON (${largeJson.length} chars) to exceed old 32KB cap and fit within 128KB cap`
);

// 13. Publish prompt partition & incomplete prompt description helpers
const fullBlankAudit = partitionPromptsForPublish(blankDeck.prompts);
assert.deepEqual(fullBlankAudit.validPrompts, []);
assert.deepEqual(fullBlankAudit.invalidIndices, [0, 1, 2]);
assert.deepEqual(fullBlankAudit.completelyBlankIndices, [0, 1, 2]);
assert.deepEqual(fullBlankAudit.partialInvalidIndices, []);

const mixedPrompts = [
  { id: 'v1', prompt: 'Favorite campus spot', matchMode: 'smart' as const, answers: [{ text: 'Library', tier: 'plankton' as const }] },
  { id: 'b2', prompt: '', matchMode: 'smart' as const, answers: [] },
  { id: 'no-q', prompt: '   ', matchMode: 'smart' as const, answers: [{ text: 'Pizza', tier: 'rare' as const }] },
  { id: 'no-a', prompt: 'Best movie', matchMode: 'smart' as const, answers: [] },
];
const mixedAudit = partitionPromptsForPublish(mixedPrompts);
assert.equal(mixedAudit.validPrompts.length, 1);
assert.equal(mixedAudit.validPrompts[0].id, 'v1');
assert.deepEqual(mixedAudit.invalidIndices, [1, 2, 3]);
assert.deepEqual(mixedAudit.completelyBlankIndices, [1]);
assert.deepEqual(mixedAudit.partialInvalidIndices, [2, 3]);

assert.equal(describeIncompletePrompt(mixedPrompts[1]), 'a prompt question and at least 1 answer');
assert.equal(describeIncompletePrompt(mixedPrompts[2]), 'a prompt question');
assert.equal(describeIncompletePrompt(mixedPrompts[3]), 'at least 1 answer');
assert.equal(describeIncompletePrompt(mixedPrompts[0]), 'valid content');

const validOnlyAudit = partitionPromptsForPublish([mixedPrompts[0]]);
assert.equal(validOnlyAudit.validPrompts.length, 1);
assert.deepEqual(validOnlyAudit.invalidIndices, []);

// 14. Crown prompt state (beat record / tied / host target / open crown / ranked)
const beatRecordState = buildCrownPromptState({
  totalDepth: 7420,
  leaderboard: [{ playerName: 'prisha', depth: 3395 }],
  isCreator: false,
  hostLabel: 'Lillie',
});
assert.equal(beatRecordState.variant, 'beat_record');
assert.equal(beatRecordState.didBeatLeader, true);
assert.equal(beatRecordState.margin, 4025);
assert.equal(beatRecordState.rank, 1);
assert.equal(beatRecordState.ctaLabel, 'STEAL #1 CROWN →');
assert.ok(beatRecordState.kicker.includes('prisha'));
assert.ok(beatRecordState.kicker.includes('+4,025m'));

const tiedState = buildCrownPromptState({
  totalDepth: 3395,
  leaderboard: [{ playerName: 'prisha', depth: 3395 }],
  isCreator: false,
  hostLabel: 'Lillie',
});
assert.equal(tiedState.variant, 'tied_top');
assert.equal(tiedState.didBeatLeader, false);
assert.equal(tiedState.margin, 0);
assert.equal(tiedState.rank, 1);

const hostTargetState = buildCrownPromptState({
  totalDepth: 4800,
  leaderboard: [],
  isCreator: true,
  hostLabel: 'Austin',
});
assert.equal(hostTargetState.variant, 'host_target');
assert.equal(hostTargetState.ctaLabel, 'SET #1 TARGET →');
assert.equal(hostTargetState.rank, 1);

const openCrownState = buildCrownPromptState({
  totalDepth: 4800,
  leaderboard: [],
  isCreator: false,
  hostLabel: 'Lillie',
});
assert.equal(openCrownState.variant, 'open_crown');
assert.equal(openCrownState.ctaLabel, 'CLAIM #1 CROWN →');
assert.ok(openCrownState.kicker.includes("Lillie's squad"));

const rankedState = buildCrownPromptState({
  totalDepth: 4200,
  leaderboard: [
    { playerName: 'Grayson', depth: 10620 },
    { playerName: 'Mia', depth: 5000 },
    { playerName: 'Sam', depth: 2000 },
  ],
  isCreator: false,
  hostLabel: '',
});
assert.equal(rankedState.variant, 'ranked');
assert.equal(rankedState.rank, 3);
assert.equal(rankedState.didBeatLeader, false);
assert.equal(rankedState.ctaLabel, 'LOG #3 SCORE →');
assert.ok(rankedState.kicker.includes('800m behind #2 Mia'));

// 15. Non-spoiler quick trap suggestions for 1-Tap Remix
const suggestions = buildQuickTrapSuggestions({
  rounds: [
    { promptIdx: 0, missedGuesses: ['heaven officals blessing', 'tacos', 'extra word ignored'] },
    { promptIdx: 4, missedGuesses: ['round5 ignored'] },
  ],
  topMissed: [
    { promptIdx: 1, displayWord: 'Tacos', hits: 9 },
    { promptIdx: 2, displayWord: 'st lucia', hits: 5 },
    { promptIdx: 0, displayWord: 'midnight ramen', hits: 4 },
    { promptIdx: 3, displayWord: 'round4 excluded', hits: 99 },
    { promptIdx: 1, displayWord: 'extra beyond limit', hits: 2 },
  ],
});
assert.equal(suggestions.length, 4);
assert.deepEqual(
  suggestions.map((s) => `${s.badge}:${s.roundIdx}:${s.word}`),
  [
    'YOUR MISS:0:heaven officals blessing',
    'YOUR MISS:0:tacos',
    'TOP MISS:2:st lucia',
    'TOP MISS:0:midnight ramen',
  ]
);
assert.deepEqual(buildQuickTrapSuggestions({ rounds: [], topMissed: [] }), []);

// 16. Remix naming grammar & malformed shortlink rescue helpers
assert.equal(buildDefaultRemixTitle('', 'Tortsillion'), 'Revenge: Tortsillion');
assert.equal(buildDefaultRemixTitle('My', 'Tortsillion'), 'Revenge: Tortsillion');
assert.equal(buildDefaultRemixTitle('Challenger', 'Tortsillion'), 'Revenge: Tortsillion');
assert.equal(buildDefaultRemixTitle('Diver #1', 'Tortsillion'), 'Revenge: Tortsillion');
assert.equal(buildDefaultRemixTitle('Anonymous Diver', 'Tortsillion'), 'Revenge: Tortsillion');
assert.equal(buildDefaultRemixTitle('Hailey', 'Tortsillion'), "Hailey's Revenge: Tortsillion");
assert.equal(buildDefaultRemixTitle('Lucas', 'Tortsillion'), "Lucas' Revenge: Tortsillion");
assert.equal(
  buildDefaultRemixTitle('Luke', "Hailey's Revenge: Tortsillion"),
  "Luke's Revenge: Tortsillion"
);
assert.equal(
  buildDefaultRemixTitle('', "My's Revenge: Eradicating Our Swab"),
  'Revenge: Eradicating Our Swab'
);

assert.equal(
  extractDirtyShortCode(
    '/d/gw8qft/%20Play%20my%20Custom%20Krillion%20dive%20%E2%80%94%20can%20you%20beat',
    'd'
  ),
  'gw8qft'
);
assert.equal(extractDirtyShortCode('/d/GW8QFT%20Play%20my', 'd'), 'gw8qft');
assert.equal(extractDirtyShortCode('/d/gw8qft.', 'd'), 'gw8qft');
assert.equal(extractDirtyShortCode('/d/gw8qft)', 'd'), 'gw8qft');
assert.equal(extractDirtyShortCode('/c/gw8qft/%20Play', 'c'), 'gw8qft');
assert.equal(extractDirtyShortCode('/d/gw8qft/', 'd'), null);
assert.equal(extractDirtyShortCode('/d/gw8qft', 'd'), null);
assert.equal(extractDirtyShortCode('/d/index.html', 'd'), null);
assert.equal(extractDirtyShortCode('/d/gw8qft/app.js', 'd'), null);
assert.equal(extractDirtyShortCode('/d/gw8qft.png', 'd'), null);
assert.equal(extractDirtyShortCode('/d/abcdefghijklmnopqrst', 'd'), null);

// 17. Auto-title derivation & anti-self-remix lineage guard
assert.equal(
  deriveAutoDiveTitle([
    { id: '1', prompt: 'Name an organelle in a cell?', matchMode: 'smart', answers: [{ text: 'Nucleus', tier: 'plankton' }] },
  ]),
  'Organelle in a cell'
);
assert.equal(
  deriveAutoDiveTitle([
    { id: '1', prompt: 'Name a car', matchMode: 'smart', answers: [{ text: 'Civic', tier: 'plankton' }] },
  ]),
  'Name a car'
);
assert.equal(
  deriveAutoDiveTitle([
    { id: '1', prompt: 'Empty round without answers', matchMode: 'smart', answers: [] },
    { id: '2', prompt: 'Guess the periodic table metalloid!!', matchMode: 'smart', answers: [{ text: 'Silicon', tier: 'schooler' }] },
  ]),
  'Periodic table metalloid'
);
const longAutoTitle = deriveAutoDiveTitle([
  {
    id: '1',
    prompt: 'List any unforgettable moments from our senior year AP Chemistry lab period four',
    matchMode: 'smart',
    answers: [{ text: 'Titration', tier: 'schooler' }],
  },
]);
assert.ok(longAutoTitle.length <= 56 && longAutoTitle.length >= 30, `Expected <=56 chars, got ${longAutoTitle}`);
assert.equal(longAutoTitle.startsWith('Unforgettable moments'), true);
assert.equal(deriveAutoDiveTitle([{ id: '1', prompt: '   ', matchMode: 'smart', answers: [] }]), 'Custom Krillion Dive');

assert.equal(shouldAttachLineageAsParent('abc123', ['abc123', 'def456']), false);
assert.equal(shouldAttachLineageAsParent('ABC123', ['abc123']), false);
assert.equal(shouldAttachLineageAsParent('', ['abc123']), false);
assert.equal(shouldAttachLineageAsParent(null, ['abc123']), false);
assert.equal(shouldAttachLineageAsParent(undefined, ['abc123']), false);
assert.equal(shouldAttachLineageAsParent('xyz789', ['abc123', 'def456']), true);

// 18. Puffer Party high-capacity packs, 4-letter guard, isomorphic engine & security snapshot
assert.equal(PUFFER_PACKS.length, 10, 'Should include all 10 high-capacity Puffer Party packs');
let totalPufferAnswers = 0;
for (const pack of PUFFER_PACKS) {
  assert.ok(pack.answers.length >= 100, `Pack ${pack.id} must have >=100 answers (has ${pack.answers.length})`);
  totalPufferAnswers += pack.answers.length;
  const seenCanon = new Set<string>();
  const seenTiers = new Set<string>();
  for (const ans of pack.answers) {
    const key = normalizeGuess(ans.text, true);
    assert.ok(!seenCanon.has(key), `Duplicate canonical "${key}" inside pack ${pack.id}`);
    seenCanon.add(key);
    seenTiers.add(ans.tier);
  }
  assert.equal(seenTiers.size, 6, `Pack ${pack.id} must cover all 6 rarity tiers`);
}
assert.ok(totalPufferAnswers >= 1350, `Expected >=1350 total Puffer answers, got ${totalPufferAnswers}`);

const countriesPack = PUFFER_PACKS.find((p) => p.id === 'world-countries-full')!;
const elementsPack = PUFFER_PACKS.find((p) => p.id === 'periodic-elements-full')!;
const usPack = PUFFER_PACKS.find((p) => p.id === 'us-states-territories')!;
assert.ok(countriesPack.answers.length >= 195);
assert.equal(elementsPack.answers.length, 118);
assert.ok(usPack.answers.length >= 50 && usPack.globalFriendly === false);

// 4-letter guard: block iraq->iran, bali->mali, chin->china, oman->iran; allow adjacent transposition lino->lion
const onlyIranAndMali = [
  { text: 'Iran', tier: 'schooler' as const },
  { text: 'Mali', tier: 'deep_cut' as const },
  { text: 'China', tier: 'plankton' as const },
  { text: 'Lion', tier: 'plankton' as const },
];
assert.equal(matchPufferGuess('iraq', onlyIranAndMali, new Set()).status, 'miss');
assert.equal(matchPufferGuess('bali', onlyIranAndMali, new Set()).status, 'miss');
assert.equal(matchPufferGuess('chin', onlyIranAndMali, new Set()).status, 'miss');
assert.equal(matchPufferGuess('oman', onlyIranAndMali, new Set()).status, 'miss');
const transRes = matchPufferGuess('lino', onlyIranAndMali, new Set());
assert.equal(transRes.status, 'hit');
assert.equal(transRes.entry?.text, 'Lion');
assert.equal(transRes.matchKind, 'fuzzy');

// Duplicate blocking BEFORE fuzzy matching neighbors
const dupNeighborPool = [
  { text: 'Canada', tier: 'plankton' as const },
  { text: 'Canad', tier: 'rare' as const },
];
assert.equal(matchPufferGuess('Canada', dupNeighborPool, new Set(['canada'])).status, 'duplicate');
assert.equal(matchPufferGuess('bartisas', cafePack.answers, new Set()).entry?.text, 'Barista');

// Analytics route normalization & dirty /p/ shortlink rescue
assert.equal(normalizeAnalyticsPath('/p/AbC123/'), '/p/:code/');
assert.equal(classifyRouteGroup('/puffer-party/'), 'puffer_party');
assert.equal(classifyRouteGroup('/puffer-party/categories/'), 'puffer_party');
assert.equal(classifyRouteGroup('/p/xyz789/'), 'puffer_room');
assert.equal(extractDirtyShortCode('/p/xyz789%20join%20now', 'p'), 'xyz789');

// Hidden fuse, 8-second floor, 3 stages, Extra-Heart Meter, Host Override & Anti-Cheat Snapshot
const fuse = createHiddenFuse('standard', false, 1000, () => 0.5);
assert.ok(fuse.explodeAtMs >= 11000 && fuse.explodeAtMs <= 29000);
const pufferRoom = createPufferRoomState({
  code: 'puff01',
  hostId: 'p1',
  hostName: 'HostA',
  packs: [countriesPack, elementsPack],
  rules: { startingHearts: 2, fuseSpeed: 'standard', suddenDeathSec: 180 },
  initialBots: 1,
  nowMs: 1000,
});
addBotToRoom(pufferRoom, 'shark');
assert.equal(resetRoomForMatch(pufferRoom, 1000, false), true);
assert.equal(pufferRoom.phase, 'countdown');
beginTurnFromCountdown(pufferRoom, 3500);
assert.equal(pufferRoom.phase, 'turn');

// Force fuse near explosion (< 2s remaining) -> verify 8s floor pushes explodeAtMs forward on valid hit
pufferRoom.fuse!.explodeAtMs = 5000;
pufferRoom.fuse!.swellingAtMs = 3600;
pufferRoom.fuse!.criticalAtMs = 4000;
assert.equal(syncFuseDangerStage(pufferRoom, 4100).stage, 'critical');
const nauruHit = submitTurnGuess(pufferRoom, 'p1', 'Nauru', 4200, pufferRoom.turnSeq);
assert.equal(nauruHit.kind, 'hit');
if (nauruHit.kind === 'hit') {
  assert.equal(nauruHit.floorApplied, true);
  assert.equal(nauruHit.item.gainedHeart, true, 'Nauru (+100%) should grant +1 Extra Heart immediately');
}
assert.ok((pufferRoom.fuse?.explodeAtMs || 0) >= 4200 + 8000, '8s floor must lift fuse to >= now + 8000ms');
const hostAfterHeart = pufferRoom.players.find((p) => p.id === 'p1')!;
assert.equal(hostAfterHeart.hearts, 3, 'Extra heart boosts 2 -> 3 up to maxHearts');

// Public snapshot MUST strip secrets (fuse timestamps, botPlan, full answer pool)
const pubSnap = toPublicRoomSnapshot(pufferRoom);
assert.equal('fuse' in pubSnap, false);
assert.equal('botPlan' in pubSnap, false);
assert.equal('sessionTokens' in pubSnap, false);
assert.equal('answers' in pubSnap.currentPrompt, false);

// Bot turn plan + Host override test on custom small deck
const smallCustomPacks = diveConfigToPufferPacks(
  {
    title: 'Small Club Deck',
    timerSeconds: 25,
    defaultMatchMode: 'smart',
    prompts: [{ id: 'c1', prompt: 'Name an inside joke', answers: [{ text: 'Midnight Ramen', tier: 'krillion' }] }],
  },
  'club99'
);
const customRoom = createPufferRoomState({
  code: 'cust01',
  hostId: 'p1',
  hostName: 'Host',
  packs: smallCustomPacks,
  initialBots: 1,
  nowMs: 1000,
});
resetRoomForMatch(customRoom, 1000, true);
const p2BotPlan = planBotTurn(customRoom, customRoom.players[1], 1000);
assert.ok(p2BotPlan.previewStages.length >= 1 && p2BotPlan.submitAtMs > 1000);
const missRes = submitTurnGuess(customRoom, 'p1', 'Scooter Pizza', 2000, customRoom.turnSeq);
assert.equal(missRes.kind, 'miss');
assert.equal(customRoom.pendingDispute?.rawWord, 'Scooter Pizza');
// Stale turnSeq rejection
assert.equal(applyHostOverride(customRoom, 'p1', customRoom.turnSeq + 99, 2100).accepted, false);
const ovRes = applyHostOverride(customRoom, 'p1', customRoom.turnSeq, 2100);
assert.equal(ovRes.accepted, true);
assert.equal(ovRes.item?.word, 'Scooter Pizza');
const boomRes = resolveFuseExplosion(customRoom, 9000);
assert.ok(boomRes && boomRes.heartsRemaining === 1);

// Puffer OG PNG 1200x630 header verification
const pufferPng = await renderPufferOgPng({
  code: 'puff01',
  title: 'World Countries & Friends',
  host: 'Hailey',
  humanCount: 3,
  botCount: 1,
  promptCount: 5,
  phase: 'lobby',
});
assert.equal(pufferPng[0], 0x89);
assert.equal(pufferPng[1], 0x50);
assert.equal(pufferPng[19], 0xb0); // width 1200 BE: 0x000004b0
assert.equal(pufferPng[23], 0x76); // height 630 BE: 0x00000276

// 10. Content moderation leetspeak, stem, and strictPublic contact guard
assert.equal(containsBlockedContent('p0rn', false), true);
assert.equal(containsBlockedContent('pornhub', false), true);
assert.equal(containsBlockedContent('hello@test.com', true), true);
assert.equal(containsBlockedContent('https://spam.example', true), true);
assert.equal(containsBlockedContent('hello friend', true), false);

// 11. Multilingual Unicode normalization (Polish ł, Norwegian ø, CJK, Hangul NFC/NFD)
const intlAnswers = [
  { text: 'Łódź', tier: 'rare' as const },
  { text: 'Tromsø', tier: 'deep_cut' as const },
  { text: '龙', tier: 'krillion' as const },
  { text: '한국', tier: 'schooler' as const },
];
assert.equal(matchPufferGuess('lodz', intlAnswers, new Set()).entry?.text, 'Łódź');
assert.equal(matchPufferGuess('tromso', intlAnswers, new Set()).entry?.text, 'Tromsø');
assert.equal(matchPufferGuess('龙', intlAnswers, new Set()).entry?.text, '龙');
const hangulNfd = '\u1112\u1161\u11AB\u1100\u116E\u11A8'; // decomposed 한국
assert.equal(matchPufferGuess(hangulNfd, intlAnswers, new Set()).entry?.text, '한국');
assert.equal(matchPufferGuess('ab', [{ text: '龍王', tier: 'krillion' }], new Set(), false).status, 'miss');
assert.equal(matchGuessAgainstAnswers('ab', [{ text: '龍王', tier: 'krillion' }], 'smart').matched, false);

// 12. Blitz Simultaneous All-Play: shared_unique + Overdrive + Squad Clear
const blitzSharedRoom = createPufferRoomState({
  code: 'blz001',
  hostId: 'p1',
  hostName: 'Alex',
  packs: [countriesPack, elementsPack],
  rules: { gameStyle: 'blitz', maxPlayers: 24, startingHearts: 2 },
  initialBots: 0,
  nowMs: 1000,
});
blitzSharedRoom.players.push({
  ...blitzSharedRoom.players[0],
  id: 'p2',
  name: 'Sam',
});
assert.equal(resetRoomForMatch(blitzSharedRoom, 1000, true), true);
assert.equal(blitzSharedRoom.waveClaimMode, 'shared_unique');
const blitzHit1 = submitTurnGuess(blitzSharedRoom, 'p1', 'France', 1500, blitzSharedRoom.turnSeq);
assert.equal(blitzHit1.kind, 'hit');
// p1 keeps typing in Blitz shared_unique for Overdrive!
const blitzOd = submitTurnGuess(blitzSharedRoom, 'p1', 'Japan', 1800, blitzSharedRoom.turnSeq);
assert.equal(blitzOd.kind, 'hit');
if (blitzOd.kind === 'hit') {
  assert.equal(blitzOd.item.overdrive, true);
}
// p2 cannot steal France, locks in Nauru -> triggers Perfect Squad Clear!
assert.equal(submitTurnGuess(blitzSharedRoom, 'p2', 'France', 2000, blitzSharedRoom.turnSeq).kind, 'duplicate');
const blitzHit2 = submitTurnGuess(blitzSharedRoom, 'p2', 'Nauru', 2200, blitzSharedRoom.turnSeq);
assert.equal(blitzHit2.kind, 'hit');
if (blitzHit2.kind === 'hit') {
  assert.equal(blitzHit2.squadClear, true);
}
assert.equal(blitzSharedRoom.phase, 'exploding');
assert.equal(blitzSharedRoom.lastExplosion?.squadClear, true);
assert.equal(advanceAfterExplosion(blitzSharedRoom, 4500), true);
assert.equal(blitzSharedRoom.phase, 'turn');

// 13. Blitz independent_blind on small custom deck (3 answers for 10 players) + anti-spoiler snapshot
const tinyCustomPacks = diveConfigToPufferPacks(
  {
    title: 'Small Class Poll',
    timerSeconds: 25,
    defaultMatchMode: 'smart',
    prompts: [
      {
        id: 't1',
        prompt: 'Best class snack',
        answers: [
          { text: 'Tacos', tier: 'plankton' },
          { text: 'Pretzels', tier: 'schooler' },
          { text: 'Strawberries', tier: 'rare' },
        ],
      },
      {
        id: 't2',
        prompt: 'Favorite weekend trip (Open Topic)',
        answers: [],
        openJudge: true,
      },
    ],
  },
  'cls001',
  true
);
assert.equal(tinyCustomPacks.length, 2);
assert.equal(tinyCustomPacks[1].openJudge, true);

const blindRoom = createPufferRoomState({
  code: 'blnd01',
  hostId: 'p1',
  hostName: 'Teacher',
  packs: tinyCustomPacks,
  isCustomDeck: true,
  rules: { gameStyle: 'blitz', maxPlayers: 24, startingHearts: 1 },
  initialBots: 0,
  nowMs: 1000,
});
for (let i = 2; i <= 10; i++) {
  blindRoom.players.push({
    ...blindRoom.players[0],
    id: `p${i}`,
    name: `Student ${i}`,
  });
}
resetRoomForMatch(blindRoom, 1000, true);
assert.equal(blindRoom.waveClaimMode, 'independent_blind');
const b1 = submitTurnGuess(blindRoom, 'p1', 'Tacos', 1200, blindRoom.turnSeq);
const b2 = submitTurnGuess(blindRoom, 'p2', 'Tacos', 1300, blindRoom.turnSeq);
assert.equal(b1.kind, 'hit');
assert.equal(b2.kind, 'hit');
const blindSnap = toPublicRoomSnapshot(blindRoom);
assert.equal(blindSnap.recentWords[0].word, '🔒 LOCKED');
assert.equal(blindSnap.players[0].bestWord, '🔒 LOCKED');

// 14. Open Party Topic (trust_open) 0-answer custom prompt + host veto + disconnect pruning + Double-KO Overtime
const openRoom = createPufferRoomState({
  code: 'open01',
  hostId: 'p1',
  hostName: 'Host',
  packs: [tinyCustomPacks[1]],
  isCustomDeck: true,
  rules: { gameStyle: 'blitz', maxPlayers: 24, startingHearts: 1, customJudgeMode: 'trust_open' },
  initialBots: 0,
  nowMs: 1000,
});
openRoom.players.push({
  ...openRoom.players[0],
  id: 'p2',
  name: 'Friend',
  connected: false,
  disconnectedAtMs: 500,
});
resetRoomForMatch(openRoom, 1000, true);
openRoom.players[1].hearts = 1;
const openHit = submitTurnGuess(openRoom, 'p1', 'Joshua Tree', 2000, openRoom.turnSeq);
assert.equal(openHit.kind, 'hit');
if (openHit.kind === 'hit') {
  assert.equal(vetoPlayedWord(openRoom, 'p1', openHit.item.seq).vetoed, true);
}
// Reset both players unsafed on 1 heart -> 1st wipeout triggers Double KO Overtime, 2nd finishes!
openRoom.players[0].safeThisRound = false;
openRoom.players[0].hearts = 1;
openRoom.players[1].connected = true;
openRoom.players[1].hearts = 1;
openRoom.players[1].safeThisRound = false;
const ko1 = resolveFuseExplosion(openRoom, 16_000);
assert.equal(ko1?.victimName, 'DOUBLE KO — OVERTIME!');
assert.equal(openRoom.overtimeUsed, true);
assert.equal(advanceAfterExplosion(openRoom, 18_500), true);
openRoom.players[0].safeThisRound = false;
openRoom.players[1].safeThisRound = false;
const ko2 = resolveFuseExplosion(openRoom, 30_000);
assert.ok(ko2);
assert.equal(openRoom.phase, 'finished');
assert.ok(openRoom.summary?.winnerName);

openRoom.players[1].connected = false;
openRoom.players[1].disconnectedAtMs = 1000;
assert.deepEqual(pruneDisconnectedHumans(openRoom, 20_000, 15_000), ['p2']);

// 15. Title non-truncation (>18 chars) & Open Party Topic persistence via codec
const titledRoom = createPufferRoomState({
  code: 'ttl001',
  title: 'Public Simultaneous Blitz Arena',
});
assert.equal(titledRoom.title, 'Public Simultaneous Blitz Arena');

const openImported = normalizeImportedDiveJson({
  title: 'Open Party',
  prompts: [{ id: 'o1', prompt: 'Funniest memory', openJudge: true, answers: [] }],
});
assert.ok(openImported && openImported.prompts.length === 1);
assert.equal(openImported.prompts[0].openJudge, true);
assert.equal(
  normalizeImportedDiveJson({
    title: 'Broken',
    prompts: [{ id: 'b1', prompt: 'Missing answers', answers: [] }],
  }),
  null
);
assert.equal(
  partitionPromptsForPublish([{ id: 'o1', prompt: 'Funniest memory', openJudge: true, answers: [] }]).invalidIndices
    .length,
  0
);

// 16. Pixel buddy selection & snapshot round-trip
assert.equal(sanitizePufferBuddy('squid', 'p1'), 'squid');
assert.ok(PUFFER_BUDDIES.includes(sanitizePufferBuddy('unknown-xyz', 'seed-42')));
const buddyRoom = createPufferRoomState({
  code: 'bdy001',
  hostName: 'Alex',
  hostBuddy: 'angler',
  initialBots: 2,
});
const buddySnap = toPublicRoomSnapshot(buddyRoom);
assert.equal(buddySnap.players[0].buddy, 'angler');
assert.ok(buddySnap.players[1].buddy && buddySnap.players[1].buddy !== 'angler');

// 17. Analytics event validation, daily rollup aggregation & merge
for (const evName of [
  'puffer_matchmake',
  'puffer_invite_copy',
  'puffer_buddy_select',
  'puffer_start',
  'puffer_pass',
  'puffer_explode',
  'puffer_finish',
]) {
  assert.equal(isValidEventName(evName), true, `event name valid: ${evName}`);
}

assert.equal(formatUtcDay(Date.UTC(2026, 11, 31, 23, 59, 59)), '2026-12-31');
assert.equal(nextUtcDay('2026-12-31'), '2027-01-01');
assert.deepEqual(listUtcDaysInRange('2026-12-30', '2027-01-02'), [
  '2026-12-30',
  '2026-12-31',
  '2027-01-01',
]);

const day1Rows: RawAnalyticsRow[] = [
  {
    ts_utc: '2026-12-30T10:00:00.000Z',
    session_id: 's1',
    event: 'page_view',
    path: '/',
    route_group: 'home',
    source: 'google',
    device: 'desktop',
    country: 'US',
    props_json: JSON.stringify({ is_return: true, ch: 'tiktok' }),
  },
  {
    ts_utc: '2026-12-30T10:00:05.000Z',
    session_id: 's1',
    event: 'maker_template_select',
    path: '/',
    route_group: 'home',
    source: 'google',
    device: 'desktop',
    country: 'US',
    props_json: JSON.stringify({ template_id: 'birthday' }),
  },
  {
    ts_utc: '2026-12-30T10:00:10.000Z',
    session_id: 's1',
    event: 'dive_round_complete',
    path: '/d/:code/',
    route_group: 'shared_dive',
    source: 'google',
    device: 'desktop',
    country: 'US',
    props_json: JSON.stringify({ outcome: 'exact' }),
  },
  {
    ts_utc: '2026-12-30T10:00:20.000Z',
    session_id: 's1',
    event: 'dive_finish',
    path: '/d/:code/',
    route_group: 'shared_dive',
    source: 'google',
    device: 'desktop',
    country: 'US',
    props_json: JSON.stringify({ mode: 'shared' }),
  },
  {
    ts_utc: '2026-12-30T10:01:00.000Z',
    session_id: 's1',
    event: 'maker_pack_load',
    path: '/',
    route_group: 'home',
    source: 'google',
    device: 'desktop',
    country: 'US',
    props_json: JSON.stringify({ pack_id: 'coffee-shop-jobs' }),
  },
  {
    ts_utc: '2026-12-30T10:01:10.000Z',
    session_id: 's1',
    event: 'scroll_depth',
    path: '/',
    route_group: 'home',
    source: 'google',
    device: 'desktop',
    country: 'US',
    props_json: JSON.stringify({ pct: 50 }),
  },
  {
    ts_utc: '2026-12-30T10:02:00.000Z',
    session_id: 's2',
    event: 'page_view',
    path: '/p/',
    route_group: 'puffer_room',
    source: 'direct',
    device: 'mobile',
    country: 'CA',
    props_json: '{bad-json',
  },
];

const rollupDay1 = aggregateRawAnalyticsRows('2026-12-30', day1Rows);
assert.equal(rollupDay1.overview.total_events, 7);
assert.equal(rollupDay1.overview.unique_sessions, 2);
assert.equal(rollupDay1.overview.page_views, 2);
assert.equal(rollupDay1.overview.engaged_sessions, 1);
assert.equal(rollupDay1.overview.single_event_sessions, 1);
assert.equal(rollupDay1.overview.returning_sessions, 1);
assert.equal(rollupDay1.overview.viral_entry_sessions, 1);
assert.equal(rollupDay1.overview.shared_finish_sessions, 1);
assert.deepEqual(rollupDay1.outcomes, [{ outcome: 'exact', count: 1 }]);
assert.deepEqual(rollupDay1.templates, [{ template_id: 'birthday', count: 1 }]);
assert.deepEqual(rollupDay1.packs, [{ pack_id: 'coffee-shop-jobs', count: 1 }]);
assert.deepEqual(rollupDay1.scroll, [{ pct: 50, sessions: 1 }]);
assert.equal(rollupDay1.countries[0].country, 'CA');

const day2Errors: RawAnalyticsRow[] = Array.from({ length: 22 }, (_, i) => ({
  ts_utc: `2026-12-31T12:00:${String(i).padStart(2, '0')}.000Z`,
  session_id: `err_${i}`,
  event: 'client_error',
  path: '/p/',
  route_group: 'puffer_room',
  source: 'direct',
  device: 'mobile',
  country: 'US',
  props_json: JSON.stringify({ msg: `boom_${i}` }),
}));
const day2Rows: RawAnalyticsRow[] = [
  {
    ts_utc: '2026-12-31T08:00:00.000Z',
    session_id: 's3',
    event: 'page_view',
    path: '/',
    route_group: 'home',
    source: 'google',
    device: 'desktop',
    country: 'US',
    props_json: '{}',
  },
  {
    ts_utc: '2026-12-31T08:01:00.000Z',
    session_id: 's3',
    event: 'puffer_matchmake',
    path: '/p/',
    route_group: 'puffer_room',
    source: 'google',
    device: 'desktop',
    country: 'US',
    props_json: '{}',
  },
  ...day2Errors,
];
const rollupDay2 = aggregateRawAnalyticsRows('2026-12-31', day2Rows);
assert.equal(rollupDay2.errors.length, 20);
assert.equal(rollupDay2.errors[0].ts_utc, '2026-12-31T12:00:21.000Z');

const mergedRollup = mergeDayRollups([rollupDay1, rollupDay2], '2026-12-30..2026-12-31');
assert.equal(mergedRollup.overview.total_events, 31);
assert.equal(mergedRollup.overview.page_views, 3);
assert.equal(mergedRollup.overview.unique_sessions, 25);
assert.equal(mergedRollup.errors.length, 20);
assert.equal(mergedRollup.errors[0].ts_utc, '2026-12-31T12:00:21.000Z');
assert.equal(
  mergedRollup.sources.find((s) => s.source === 'google')?.sessions,
  2
);
assert.equal(
  mergedRollup.events.find((e) => e.event === 'page_view')?.count,
  3
);

// Regression tests: PufferRoom alarm scheduling never spins at 40ms when idle deadline has elapsed
{
  const baseNow = 1_700_000_000_000;
  const idleRoom = createPufferRoomState({
    code: 'idle01',
    title: 'Idle Test Room',
    hostId: 'p1',
    hostName: 'Host',
    hostToken: 'tok_host',
    hostConnected: true,
    packs: PUFFER_PACKS.slice(0, 1),
    rules: { gameStyle: 'classic' },
    initialBots: 1,
    nowMs: baseNow,
  });

  // Active socket idle past 20 min must NOT return nowMs + 40ms
  const elapsedPast20m = baseNow + 25 * 60_000;
  const nextActiveIdle = computeNextPufferAlarmMs(idleRoom, 1, elapsedPast20m);
  assert.ok(nextActiveIdle !== null && nextActiveIdle >= elapsedPast20m + 15_000, 'past idle deadline must back off >= 15s');

  // 0 active sockets before 10 min schedules exactly lastActivityMs + 10 min
  const checkAt5m = baseNow + 5 * 60_000;
  assert.equal(computeNextPufferAlarmMs(idleRoom, 0, checkAt5m), baseNow + 10 * 60_000);

  // Active classic turn schedules upcoming fuse swelling stage (or bot plan if earlier)
  assert.equal(resetRoomForMatch(idleRoom, baseNow, true), true);
  assert.equal(idleRoom.phase, 'turn');
  assert.ok(idleRoom.fuse, 'turn has active fuse');
  const expectedTurnNext =
    idleRoom.botPlan && idleRoom.botPlan.submitAtMs < idleRoom.fuse!.swellingAtMs
      ? idleRoom.botPlan.submitAtMs
      : idleRoom.fuse!.swellingAtMs;
  assert.equal(computeNextPufferAlarmMs(idleRoom, 1, baseNow + 100), expectedTurnNext);
}

// Regression test: chunked streaming analytics accumulator matches single-pass aggregateRawAnalyticsRows
{
  const combinedRows = [...day1Rows, ...day2Rows];
  const singlePass = aggregateRawAnalyticsRows('2026-12-30', combinedRows);
  const acc = createAnalyticsDayAccumulator('2026-12-30');
  acc.ingest(combinedRows.slice(0, 3));
  acc.ingest(combinedRows.slice(3, 9));
  acc.ingest(combinedRows.slice(9));
  assert.equal(acc.count, combinedRows.length);
  assert.deepEqual(acc.finalize(), singlePass);
}

// Wave 1-3 Tests: Reel Builder, Matcher Equivalents + Core Noun + Closeness + Bullets, OpenJudge, Blitz Bots & Local Elimination
{
  // 1. diveConfigToReelScript prioritizes prompt with highest rarity tier & note + attaches /c code
  const sampleCfg = createBlankDiveConfig(2);
  sampleCfg.title = 'Coffee Squad Secrets';
  sampleCfg.prompts[0].prompt = 'Standard pick';
  sampleCfg.prompts[0].answers = [{ text: 'Drip', tier: 'plankton' }];
  sampleCfg.prompts[1].prompt = 'Secret cafe order';
  sampleCfg.prompts[1].answers = [
    { text: 'Latte', tier: 'plankton' },
    { text: 'Lavender Oat Matcha', tier: 'krillion', note: 'Only on Tuesdays!' },
  ];
  const reel = diveConfigToReelScript(sampleCfg, { code: 'k7m9p2' });
  assert.ok(reel.scenes.length >= 1 && reel.scenes.length <= 2);
  assert.equal(reel.scenes[0].prompt, 'Secret cafe order');
  assert.ok(reel.scenes[0].attempts.some((a) => a.outcome === 'hit' && a.tier === 'krillion' && a.note === 'Only on Tuesdays!'));
  assert.ok(reel.ctaHandle.includes('K7M9P2'));
  assert.equal(reel.liveDiveCode, 'K7M9P2');

  // 2. UNIVERSAL_EQUIVALENTS, modifier+core-noun match, closeness, and parseBulkAnswers bullet trimming
  const equivAnswers = [
    { text: 'United States', tier: 'plankton' as const },
    { text: 'New York City', tier: 'schooler' as const },
    { text: 'Pumpkin Spice Latte', tier: 'rare' as const },
    { text: 'Macchiato', tier: 'deep_cut' as const },
  ];
  assert.equal(matchGuessAgainstAnswers('usa', equivAnswers, 'smart').entry?.text, 'United States');
  assert.equal(matchGuessAgainstAnswers('NYC', equivAnswers, 'smart').entry?.text, 'New York City');
  assert.equal(matchGuessAgainstAnswers('psl', equivAnswers, 'smart').entry?.text, 'Pumpkin Spice Latte');
  assert.equal(matchGuessAgainstAnswers('caramel macchiato', equivAnswers, 'smart').entry?.text, 'Macchiato');

  const closeMiss = matchGuessAgainstAnswers('Mackiattoz', [{ text: 'Macchiato', tier: 'krillion' }], 'smart');
  assert.equal(closeMiss.matched, false);
  assert.ok(typeof closeMiss.closeness === 'number' && closeMiss.closeness >= 0.5, 'near miss in smart mode returns positive closeness');
  const strictMiss = matchGuessAgainstAnswers('Mackiato', [{ text: 'Macchiato', tier: 'krillion' }], 'strict');
  assert.equal(strictMiss.matched, false);
  assert.equal(strictMiss.closeness, 0);

  const bulled = parseBulkAnswers('- Oat Latte\n* Iced Matcha, rare\n• Cortado | deep_cut | Morning pick\n1. Flat White');
  assert.equal(bulled.length, 4);
  assert.equal(bulled[0].text, 'Oat Latte');
  assert.equal(bulled[1].text, 'Iced Matcha');
  assert.equal(bulled[1].tier, 'rare');
  assert.equal(bulled[2].text, 'Cortado');
  assert.equal(bulled[2].note, 'Morning pick');
  assert.equal(bulled[3].text, 'Flat White');

  // 3. partitionPromptsForPublish accepts openJudge with empty answers & counts blank rounds properly
  const openCfg = createBlankDiveConfig(2);
  openCfg.prompts[0].prompt = 'Wildest squad memory?';
  openCfg.prompts[0].openJudge = true;
  openCfg.prompts[1].prompt = '';
  const openAudit = partitionPromptsForPublish(openCfg.prompts);
  assert.equal(openAudit.validPrompts.length, 1);
  assert.deepEqual(openAudit.invalidIndices, [1]);
  assert.equal(openAudit.partialInvalidIndices.length, 0);

  // 4. planBlitzBots wave miss curve + resolveFuseExplosion(..., true) local solo elimination
  const blitzNow = 1_700_000_500_000;
  const blitzRoom = createPufferRoomState({
    code: 'blz01',
    title: 'Blitz Test',
    hostId: 'p1',
    hostName: 'Solo',
    hostToken: 'tok_solo',
    hostConnected: true,
    packs: PUFFER_PACKS.slice(0, 1),
    rules: { gameStyle: 'blitz', startingHearts: 1 },
    initialBots: 2,
    nowMs: blitzNow,
  });
  resetRoomForMatch(blitzRoom, blitzNow, true);
  assert.equal(blitzRoom.phase, 'turn');
  const waveDur = blitzRoom.fuse ? blitzRoom.fuse.explodeAtMs - blitzNow : 15_000;
  const missPlans = planBlitzBots(blitzRoom, blitzNow, () => 0.05);
  assert.equal(missPlans.length, 2);
  assert.ok(missPlans[0].submitAtMs > blitzNow + waveDur, 'low RNG triggers bot miss past fuse explosion');

  const hitPlans = planBlitzBots(blitzRoom, blitzNow, () => 0.9);
  assert.equal(hitPlans.length, 2);
  assert.ok(hitPlans[0].submitAtMs < blitzNow + waveDur, 'high RNG triggers timely bot pass');

  // Mark bots safe this round and human unsafed with 1 heart -> endIfNoAliveHumans = true ends game despite >1 alive bots
  for (const botPlayer of blitzRoom.players.filter((p) => p.isBot)) {
    botPlayer.safeThisRound = true;
  }
  const boom = resolveFuseExplosion(blitzRoom, blitzNow + 15_000, true);
  assert.ok(boom);
  assert.equal(blitzRoom.players.find((p) => p.id === 'p1')?.alive, false);
  assert.equal(blitzRoom.phase, 'finished', 'local bot game ends when last alive human loses final heart');
}

// =========================================================================
// 11. CSV score export formatting & formula-injection neutralization tests
// =========================================================================
{
  assert.equal(escapeCsvCell('=SUM(1,1)'), '"\'=SUM(1,1)"');
  assert.equal(escapeCsvCell('+1+2'), "'+1+2");
  assert.equal(escapeCsvCell('-cmd'), "'-cmd");
  assert.equal(escapeCsvCell('@evil'), "'@evil");
  assert.equal(escapeCsvCell('  =IMPORTXML("x")'), '"\'  =IMPORTXML(""x"")"');
  assert.equal(escapeCsvCell('\tleading_tab'), "'\tleading_tab");
  assert.equal(escapeCsvCell('Kyle, "Champ"'), '"Kyle, ""Champ"""');
  assert.equal(escapeCsvCell(285), '285');
  assert.equal(escapeCsvCell(null), '');

  const csv = formatScoresCsv([
    {
      playerName: 'Kyle, "Champ"',
      depth: 310,
      score: 1240,
      gridText: '🐡💎🔥',
      funnyMiss: '=HYPERLINK("https://evil.test","click")',
      createdAt: '2026-12-10 12:00:00',
    },
    {
      playerName: '=SUM(1,1)',
      depth: 120,
      score: 420,
      gridText: '🌊❌',
      funnyMiss: 'a, "b"\nline2',
      createdAt: '2026-12-10 12:01:00',
    },
  ]);

  assert.ok(csv.startsWith('\uFEFFrank,player_name,depth_m,score_pts,round_grid,top_no_echo,submitted_at_utc\r\n'));
  assert.ok(csv.endsWith('\r\n'));
  assert.ok(csv.includes('1,"Kyle, ""Champ""",310,1240,🐡💎🔥,"\'=HYPERLINK(""https://evil.test"",""click"")",2026-12-10 12:00:00\r\n'));
  assert.ok(csv.includes('2,"\'=SUM(1,1)",120,420,🌊❌,"a, ""b""\nline2",2026-12-10 12:01:00\r\n'));

  const emptyCsv = formatScoresCsv([]);
  assert.equal(emptyCsv, '\uFEFFrank,player_name,depth_m,score_pts,round_grid,top_no_echo,submitted_at_utc\r\n');
}

// =========================================================================
// 12. Mobile soft-keyboard visualViewport math, scroll delta & Puffer ring layout
// =========================================================================
{
  // iOS Safari overlay keyboard (layoutHeight unchanged, vvHeight shrinks, vvTop > 0)
  const iosSnap = computeMobileKeyboardSnapshot({
    innerWidth: 390,
    layoutHeight: 844,
    vvHeight: 430,
    vvTop: 140,
    vvLeft: 0,
    vvWidth: 390,
    baselineHeight: 844,
    focusedEditable: true,
  });
  assert.equal(iosSnap.open, true);
  assert.equal(iosSnap.tight, false);
  assert.equal(iosSnap.vvTop, 140);
  assert.equal(iosSnap.overlayKbHeight, 414);
  assert.equal(iosSnap.kbHeight, 414);

  // Android Chrome resizes-content keyboard (layoutHeight shrinks with vvHeight, vvTop === 0)
  const androidSnap = computeMobileKeyboardSnapshot({
    innerWidth: 390,
    layoutHeight: 410,
    vvHeight: 410,
    vvTop: 0,
    vvLeft: 0,
    vvWidth: 390,
    baselineHeight: 844,
    focusedEditable: true,
  });
  assert.equal(androidSnap.open, true);
  assert.equal(androidSnap.tight, true);
  assert.equal(androidSnap.overlayKbHeight, 0);
  assert.equal(androidSnap.kbHeight, 434);

  // Tight landscape mobile
  const tightSnap = computeMobileKeyboardSnapshot({
    innerWidth: 667,
    layoutHeight: 375,
    vvHeight: 280,
    vvTop: 0,
    vvLeft: 0,
    vvWidth: 667,
    baselineHeight: 375,
    focusedEditable: true,
  });
  assert.equal(tightSnap.open, true);
  assert.equal(tightSnap.tight, true);

  // Desktop viewport never activates mobile keyboard pin
  const desktopSnap = computeMobileKeyboardSnapshot({
    innerWidth: 1280,
    layoutHeight: 800,
    vvHeight: 450,
    vvTop: 50,
    vvLeft: 0,
    vvWidth: 1280,
    baselineHeight: 800,
    focusedEditable: true,
  });
  assert.equal(desktopSnap.open, false);
  assert.equal(desktopSnap.tight, false);
  assert.equal(desktopSnap.overlayKbHeight, 0);
  assert.equal(desktopSnap.kbHeight, 0);

  // Resting mobile viewport without editable focus stays closed
  const restSnap = computeMobileKeyboardSnapshot({
    innerWidth: 390,
    layoutHeight: 844,
    vvHeight: 844,
    vvTop: 0,
    vvLeft: 0,
    vvWidth: 390,
    baselineHeight: 844,
    focusedEditable: false,
  });
  assert.equal(restSnap.open, false);

  // Android Hide-Keyboard without blur on normal phone -> open === false
  const androidHideSnap = computeMobileKeyboardSnapshot({
    innerWidth: 390,
    layoutHeight: 844,
    vvHeight: 844,
    vvTop: 0,
    vvLeft: 0,
    vvWidth: 390,
    baselineHeight: 844,
    focusedEditable: true,
  });
  assert.equal(androidHideSnap.open, false);

  // Android Hide-Keyboard without blur on small WebView (<= 540px baseline) -> open === false
  const smallWebviewHideSnap = computeMobileKeyboardSnapshot({
    innerWidth: 375,
    layoutHeight: 520,
    vvHeight: 520,
    vvTop: 0,
    vvLeft: 0,
    vvWidth: 375,
    baselineHeight: 520,
    focusedEditable: true,
  });
  assert.equal(smallWebviewHideSnap.open, false);

  // iOS Safari blur/Done mid-dismiss animation -> open === false
  const iosBlurDismissSnap = computeMobileKeyboardSnapshot({
    innerWidth: 390,
    layoutHeight: 844,
    vvHeight: 624,
    vvTop: 0,
    vvLeft: 0,
    vvWidth: 390,
    baselineHeight: 844,
    focusedEditable: false,
  });
  assert.equal(iosBlurDismissSnap.open, false);

  // Pinch-zoom must not trigger fake mobile keyboard overlay
  const pinchZoomSnap = computeMobileKeyboardSnapshot({
    innerWidth: 390,
    layoutHeight: 844,
    vvHeight: 560,
    vvTop: 40,
    vvLeft: 20,
    vvWidth: 260,
    vvScale: 1.5,
    baselineHeight: 844,
    focusedEditable: true,
  });
  assert.equal(pinchZoomSnap.open, false);
  assert.equal(pinchZoomSnap.overlayKbHeight, 0);

  // Scroll delta: element obscured below iOS keyboard -> positive scroll
  const belowDelta = computeKeyboardScrollDelta({
    rectTop: 640,
    rectBottom: 688,
    vvTop: 120,
    vvHeight: 400,
  });
  assert.ok(belowDelta > 0, 'obscured lower input must scroll down into visible band');

  // Element hidden above visual viewport -> negative scroll
  const aboveDelta = computeKeyboardScrollDelta({
    rectTop: 30,
    rectBottom: 74,
    vvTop: 140,
    vvHeight: 400,
  });
  assert.ok(aboveDelta < 0, 'element above visual viewport must scroll up into visible band');

  // Element already cleanly inside visible band -> 0
  const visibleDelta = computeKeyboardScrollDelta({
    rectTop: 220,
    rectBottom: 268,
    vvTop: 120,
    vvHeight: 400,
  });
  assert.equal(visibleDelta, 0);

  // Element clipped inside a bounded scrollable dialog -> positive scroll
  const modalDelta = computeKeyboardScrollDelta({
    rectTop: 520,
    rectBottom: 564,
    vvTop: 120,
    vvHeight: 400,
    containerTop: 128,
    containerBottom: 504,
  });
  assert.ok(modalDelta > 0, 'modal input below visible container edge must scroll into view');

  // Compact Puffer ring layout stays between card & dock when keyboard is open on 390x320
  const kbRing = computeRingLayout(['p1', 'p2', 'p3', 'p4', 'p5', 'p6'], 390, 320, {
    hasRightSidebar: false,
    kbOpen: true,
    isLobby: false,
  });
  assert.equal(kbRing.seats.length, 6);
  for (const seat of kbRing.seats) {
    assert.ok(seat.y >= 80 && seat.y <= 262, `seat ${seat.id} y=${seat.y} out of safe clearing`);
    assert.ok(seat.scale <= 0.72, `seat ${seat.id} scale=${seat.scale} should compact for kb`);
  }
}

// ---------------------------------------------------------------------------
// Puffer WebSocket Reconnect, Sharded Matchmaker & DO Rate-Limit Helpers
// ---------------------------------------------------------------------------
{
  // Terminal vs retryable WS close codes
  assert.equal(isTerminalWsCloseCode(1000), true);
  assert.equal(isTerminalWsCloseCode(4001), true);
  assert.equal(isTerminalWsCloseCode(4002), true);
  assert.equal(isTerminalWsCloseCode(4003), true);
  assert.equal(isTerminalWsCloseCode(1006), false);
  assert.equal(isTerminalWsCloseCode(1012), false);
  assert.equal(isTerminalWsCloseCode(4000), false);

  // Backoff schedule: first 5 attempts stay strictly under 15_000ms grace TTL, exhausted at 6
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5].map((i) => computeWsReconnectDelayMs(i)),
    [...WS_RECONNECT_DELAYS_MS]
  );
  const firstFiveTotal = WS_RECONNECT_DELAYS_MS.slice(0, 5).reduce((a, b) => a + b, 0);
  assert.ok(firstFiveTotal < 15_000, `first 5 delays=${firstFiveTotal}ms must fit inside 15s grace window`);
  assert.equal(computeWsReconnectDelayMs(6), null);
  assert.equal(computeWsReconnectDelayMs(-1), null);
  assert.equal(computeWsReconnectDelayMs(1.5), null);

  // Queue key canonicalization & coordinator sharding
  assert.equal(normalizeMatchmakerQueueKey({ scope: 'public', gameStyle: 'blitz' }), 'public:blitz');
  assert.equal(normalizeMatchmakerQueueKey({ scope: 'public', gameStyle: 'classic' }), 'public:classic');
  assert.equal(
    normalizeMatchmakerQueueKey({ scope: 'dive', gameStyle: 'blitz', diveCode: 'AbC123' }),
    'dive:abc123:blitz'
  );
  assert.equal(
    normalizeMatchmakerQueueKey({ scope: 'dive', gameStyle: 'classic', diveCode: 'bad!' }),
    'public:classic'
  );
  assert.equal(
    normalizeMatchmakerQueueKey({ queueKey: 'DIVE:xyz789:CLASSIC' }),
    'dive:xyz789:classic'
  );
  assert.equal(getMatchmakerCoordinatorName('public:blitz'), '__mm_v2__:public:blitz');
  assert.equal(getMatchmakerCoordinatorName('dive:abc123:classic'), '__mm_v2__:dive:abc123:classic');

  // Internal DO names must always be blocked from external room endpoints
  assert.equal(isReservedInternalDoName('__matchmaker_v1__'), true);
  assert.equal(isReservedInternalDoName('__mm_v2__:public:blitz'), true);
  assert.equal(isReservedInternalDoName('__rl_v1__:room:4'), true);
  assert.equal(isReservedInternalDoName('room:123'), true);
  assert.equal(isReservedInternalDoName('gc53mx'), false);
  assert.equal(isReservedInternalDoName('a7b9-c2'), false);

  // Deterministic 16-shard hashing across IPs
  const shardA = computeRateLimitShardName('room', '203.0.113.10', 16);
  const shardA2 = computeRateLimitShardName('room', '203.0.113.10', 16);
  assert.equal(shardA, shardA2);
  assert.match(shardA, /^__rl_v1__:room:(?:[0-9]|1[0-5])$/);
  const uniqueShards = new Set<string>();
  for (let i = 0; i < 48; i++) {
    uniqueShards.add(computeRateLimitShardName('room', `198.51.100.${i}`, 16));
  }
  assert.ok(uniqueShards.size >= 8, `expected deterministic spread across shards, got ${uniqueShards.size}`);

  // Two-phase rate limit rules: burst (8/min) blocks without burning hourly quota (60/hr)
  const buckets: RateLimitBucketState = {};
  const rules = [
    { name: 'burst', limit: 8, windowMs: 60_000 },
    { name: 'hourly', limit: 60, windowMs: 3_600_000 },
  ];
  const t0 = 1_000_000;
  for (let i = 0; i < 8; i++) {
    const res = evaluateRateLimitRules(buckets, '1.2.3.4', rules, t0 + i * 1000);
    assert.equal(res.allowed, true);
    assert.equal(res.blockedBy, null);
  }
  const blockedBurst = evaluateRateLimitRules(buckets, '1.2.3.4', rules, t0 + 8_000);
  assert.equal(blockedBurst.allowed, false);
  assert.equal(blockedBurst.blockedBy, 'burst');
  assert.equal(blockedBurst.retryAfterSec, 52);
  // Hourly counter must remain 8 (not 9!) after burst rejection
  assert.equal(buckets['1.2.3.4:hourly'].count, 8);

  // Burst resets after 60_000ms while hourly accumulates across waves up to 60
  let totalAllowed = 8;
  for (let wave = 1; wave <= 7; wave++) {
    const waveStart = t0 + wave * 65_000;
    for (let i = 0; i < 8; i++) {
      const r = evaluateRateLimitRules(buckets, '1.2.3.4', rules, waveStart + i * 500);
      if (r.allowed) {
        totalAllowed += 1;
      } else {
        assert.equal(r.blockedBy, 'hourly');
        assert.equal(totalAllowed, 60);
      }
    }
  }
  assert.equal(totalAllowed, 60);
  const blockedHourly = evaluateRateLimitRules(buckets, '1.2.3.4', rules, t0 + 8 * 65_000);
  assert.equal(blockedHourly.allowed, false);
  assert.equal(blockedHourly.blockedBy, 'hourly');

  // Simultaneous saturation of burst + hourly -> returns stricter hourly block with max retryAfterSec
  const dualSaturated: RateLimitBucketState = {
    '9.9.9.9:burst': { count: 8, resetAtMs: t0 + 25_000 },
    '9.9.9.9:hourly': { count: 60, resetAtMs: t0 + 1_800_000 },
  };
  const dualBlocked = evaluateRateLimitRules(dualSaturated, '9.9.9.9', rules, t0);
  assert.equal(dualBlocked.allowed, false);
  assert.equal(dualBlocked.blockedBy, 'hourly');
  assert.equal(dualBlocked.retryAfterSec, 1800);

  // Guard against __-prefixed diveCode & queueKey injection
  assert.equal(
    normalizeMatchmakerQueueKey({ scope: 'dive', gameStyle: 'blitz', diveCode: '__evil' }),
    'public:blitz'
  );
  assert.equal(
    normalizeMatchmakerQueueKey({ queueKey: 'dive:__evil:classic', gameStyle: 'classic' }),
    'public:classic'
  );

  // Pruning expired buckets and capping max entries preserves hotter burst/hourly entries over 1-hit passersby
  const mixedBuckets: RateLimitBucketState = {
    old1: { count: 3, resetAtMs: 500 },
    old2: { count: 5, resetAtMs: 999 },
    hotBurst: { count: 7, resetAtMs: 2000 },
    lowPasser: { count: 1, resetAtMs: 3000 },
    hotHourly: { count: 40, resetAtMs: 4000 },
  };
  assert.equal(pruneExpiredRateLimitBuckets(mixedBuckets, 1000, 2), true);
  assert.equal('old1' in mixedBuckets, false);
  assert.equal('old2' in mixedBuckets, false);
  assert.equal('lowPasser' in mixedBuckets, false); // evicted lowest-count passerby first
  assert.equal('hotBurst' in mixedBuckets, true);
  assert.equal('hotHourly' in mixedBuckets, true);
  assert.equal(Object.keys(mixedBuckets).length, 2);
}

// ---------------------------------------------------------------------------
// Academic abbreviations, stop-article strip & multi-word typo tolerance
// ---------------------------------------------------------------------------
{
  const bioHistoryAnswers: AnswerEntry[] = [
    { text: 'Deoxyribonucleic acid', tier: 'krillion' },
    { text: 'Endoplasmic Reticulum', tier: 'rare' },
    { text: 'United States', tier: 'plankton' },
    { text: 'World War II', tier: 'too_clever' },
    { text: 'Treaty of Versailles', tier: 'schooler' },
    { text: 'Magna Carta', tier: 'schooler' },
    { text: 'iPhone 16', tier: 'plankton' },
  ];

  // Puffer Party non-strict universal equivalents (2-3 letter abbreviations + duplicate check)
  const used = new Set<string>();
  const dnaHit = matchPufferGuess('DNA', bioHistoryAnswers, used, false);
  assert.equal(dnaHit.status, 'hit');
  assert.equal(dnaHit.entry?.text, 'Deoxyribonucleic acid');
  used.add(dnaHit.canonical);
  assert.equal(matchPufferGuess('dna', bioHistoryAnswers, used, false).status, 'duplicate');

  const usaHit = matchPufferGuess('USA', bioHistoryAnswers, used, false);
  assert.equal(usaHit.status, 'hit');
  assert.equal(usaHit.entry?.text, 'United States');

  const ww2Hit = matchPufferGuess('ww2', bioHistoryAnswers, used, false);
  assert.equal(ww2Hit.status, 'hit');
  assert.equal(ww2Hit.entry?.text, 'World War II');

  // Strict mode rejects un-aliased universal equivalent
  assert.equal(matchPufferGuess('dna', bioHistoryAnswers, new Set(), true).status, 'miss');

  // Solo dive smart matching: stop-articles + conservative multi-word per-word typos
  const magna = matchGuessAgainstAnswers('the magna carta', bioHistoryAnswers, 'smart');
  assert.equal(magna.matched, true);
  assert.equal(magna.entry?.text, 'Magna Carta');

  const versaillesNoOf = matchGuessAgainstAnswers('treaty versailles', bioHistoryAnswers, 'smart');
  assert.equal(versaillesNoOf.matched, true);
  assert.equal(versaillesNoOf.entry?.text, 'Treaty of Versailles');

  const versaillesTypo = matchGuessAgainstAnswers('trety of versailes', bioHistoryAnswers, 'smart');
  assert.equal(versaillesTypo.matched, true);
  assert.equal(versaillesTypo.entry?.text, 'Treaty of Versailles');

  const dnaTypo = matchGuessAgainstAnswers('deoxyribonuclic acid', bioHistoryAnswers, 'smart');
  assert.equal(dnaTypo.matched, true);
  assert.equal(dnaTypo.entry?.text, 'Deoxyribonucleic acid');

  const erMultiTypo = matchGuessAgainstAnswers('endoplsmic reticlum', bioHistoryAnswers, 'smart');
  assert.equal(erMultiTypo.matched, true);
  assert.equal(erMultiTypo.entry?.text, 'Endoplasmic Reticulum');

  // Numeric & short-word guardrails stay strict
  assert.equal(matchGuessAgainstAnswers('iPhone 14', bioHistoryAnswers, 'smart').matched, false);
  assert.equal(matchGuessAgainstAnswers('World War One', bioHistoryAnswers, 'smart').matched, false);
}

// 13. Pipe-formatted AI deck prompt, LLM Markdown/fullwidth bulk paste parsing, & pipe serializer
{
  const aiPrompt = buildAiDeckPrompt('Name a famous movie villain');
  assert.ok(aiPrompt.includes('Name a famous movie villain'));
  assert.ok(aiPrompt.includes('NEVER use commas as separators'));
  assert.ok(aiPrompt.includes('plankton | too_clever | schooler | rare | deep_cut | krillion'));
  assert.ok(!aiPrompt.includes('Answer, tier'));
  assert.ok(!/\bkrill\b/i.test(aiPrompt));
  assert.ok(!/\breef\b/i.test(aiPrompt));

  const exampleSection = aiPrompt.split('Example format:\n')[1] || '';
  const exampleLines = exampleSection.split('\n').filter(Boolean);
  assert.equal(exampleLines.length, 6);
  const parsedExamples = parseBulkAnswers(exampleLines.join('\n'));
  assert.deepEqual(
    parsedExamples.map((e) => e.tier),
    ['plankton', 'too_clever', 'schooler', 'rare', 'deep_cut', 'krillion']
  );
  assert.equal(parsedExamples[4].note, 'Classic Roman cured pork cheek');
  assert.equal(parsedExamples[5].note, 'Ultra-rare coastal chef flex');

  // Markdown code fences, Markdown table outer pipes & headers/separators, fullwidth pipe, & legacy aliases
  const llmMessyOutput = [
    '```text',
    '| Answer | Tier | Note |',
    '| --- | --- | --- |',
    '| Espresso | plankton |',
    '| Cortado | deep_cut | Equal espresso and milk |',
    '拉面 ｜ krillion ｜ 凌晨两点的回忆',
    'Matcha, krill',
    'Oat Milk | reef',
    '```',
  ].join('\n');
  const parsedMessy = parseBulkAnswers(llmMessyOutput);
  assert.equal(parsedMessy.length, 5);
  assert.equal(parsedMessy[0].text, 'Espresso');
  assert.equal(parsedMessy[0].tier, 'plankton');
  assert.equal(parsedMessy[1].text, 'Cortado');
  assert.equal(parsedMessy[1].tier, 'deep_cut');
  assert.equal(parsedMessy[1].note, 'Equal espresso and milk');
  assert.equal(parsedMessy[2].text, '拉面');
  assert.equal(parsedMessy[2].tier, 'krillion');
  assert.equal(parsedMessy[2].note, '凌晨两点的回忆');
  assert.equal(parsedMessy[3].text, 'Matcha');
  assert.equal(parsedMessy[3].tier, 'too_clever');
  assert.equal(parsedMessy[4].text, 'Oat Milk');
  assert.equal(parsedMessy[4].tier, 'schooler');

  const serialized = serializeAnswersToBulk(parsedMessy);
  assert.ok(serialized.includes('Espresso | plankton'));
  assert.ok(!serialized.includes('Espresso, plankton'));
  const roundTripped = parseBulkAnswers(serialized);
  assert.deepEqual(
    roundTripped.map((e) => ({ text: e.text, tier: e.tier, note: e.note })),
    parsedMessy.map((e) => ({ text: e.text, tier: e.tier, note: e.note }))
  );
}

// Random round pool selection, sampling, formatting & codec round-trip
{
  // Sequential default (no shuffle, no cap)
  assert.deepEqual(
    selectSessionPromptIndices(12, {}),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
  );

  // Cap without shuffle picks first N
  assert.deepEqual(
    selectSessionPromptIndices(12, { roundsPerGame: 7 }),
    [0, 1, 2, 3, 4, 5, 6]
  );

  // Cap >= pool length safely clamps to pool length
  assert.deepEqual(
    selectSessionPromptIndices(5, { roundsPerGame: 7 }),
    [0, 1, 2, 3, 4]
  );

  // Edge cases: empty pool, 1-prompt pool, fractional/negative/zero cap
  assert.deepEqual(selectSessionPromptIndices(0, { shufflePrompts: true, roundsPerGame: 7 }), []);
  assert.deepEqual(selectSessionPromptIndices(1, { shufflePrompts: true, roundsPerGame: 7 }), [0]);
  assert.deepEqual(selectSessionPromptIndices(4, { roundsPerGame: 0 }), [0, 1, 2, 3]);
  assert.deepEqual(selectSessionPromptIndices(4, { roundsPerGame: -3 }), [0, 1, 2, 3]);

  // Deterministic LCG RNG: shuffle + sample 7 from 20 produces 7 unique valid indices
  const makeRng = (seed: number) => {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(1664525, s) + 1013904223) >>> 0;
      return s / 0x100000000;
    };
  };
  const drawA = selectSessionPromptIndices(20, { shufflePrompts: true, roundsPerGame: 7 }, makeRng(42));
  const drawB = selectSessionPromptIndices(20, { shufflePrompts: true, roundsPerGame: 7 }, makeRng(99));
  assert.equal(drawA.length, 7);
  assert.equal(new Set(drawA).size, 7);
  assert.ok(drawA.every((idx) => idx >= 0 && idx < 20));
  assert.notDeepEqual(drawA, [0, 1, 2, 3, 4, 5, 6]);
  assert.notDeepEqual(drawA, drawB);

  // RNG boundary clamping (1.0 / NaN / negative should never produce out-of-range indices)
  const badHigh = selectSessionPromptIndices(10, { shufflePrompts: true, roundsPerGame: 7 }, () => 1);
  assert.equal(badHigh.length, 7);
  assert.equal(new Set(badHigh).size, 7);
  assert.ok(badHigh.every((idx) => idx >= 0 && idx < 10));
  const badNan = selectSessionPromptIndices(10, { shufflePrompts: true, roundsPerGame: 7 }, () => Number.NaN);
  assert.equal(badNan.length, 7);
  assert.ok(badNan.every((idx) => idx >= 0 && idx < 10));

  // Depth scaling for sampled 7 rounds still hits Challenger Deep (~10,920m)
  assert.equal(computeMetersForTier('krillion', 7) * 7, 10920);

  // Summary formatter
  assert.equal(formatPromptPoolSummary(5, {}), '5 prompts');
  assert.equal(formatPromptPoolSummary(1, {}), '1 prompt');
  assert.equal(formatPromptPoolSummary(1, { shufflePrompts: true }), '1 prompt');
  assert.equal(formatPromptPoolSummary(12, { shufflePrompts: true }), '12 shuffled prompts');
  assert.equal(
    formatPromptPoolSummary(12, { shufflePrompts: true, roundsPerGame: 7 }),
    '7 random of 12 prompts'
  );
  assert.equal(formatPromptPoolSummary(12, { roundsPerGame: 7 }), '7 of 12 prompts');
  assert.equal(
    formatPromptPoolSummary(5, { shufflePrompts: true, roundsPerGame: 7 }),
    '5 shuffled prompts'
  );

  // Codec normalization & fallback URL round-trip
  const largePrompts = Array.from({ length: 12 }, (_, i) => ({
    id: `rnd-${i + 1}`,
    prompt: `Category ${i + 1}`,
    answers: [{ text: `Answer ${i + 1}`, tier: 'krillion' as const }],
  }));
  const normalizedRandom = normalizeImportedDiveJson({
    title: 'Big Random Theme',
    timerSeconds: 25,
    shufflePrompts: true,
    roundsPerGame: 7,
    prompts: largePrompts,
  });
  assert.ok(normalizedRandom);
  assert.equal(normalizedRandom.shufflePrompts, true);
  assert.equal(normalizedRandom.roundsPerGame, 7);
  const decodedRandom = decodeDiveFallbackPayload(encodeDiveFallbackPayload(normalizedRandom));
  assert.ok(decodedRandom);
  assert.equal(decodedRandom.shufflePrompts, true);
  assert.equal(decodedRandom.roundsPerGame, 7);
  assert.equal(decodedRandom.prompts.length, 12);

  // Omitted when false/0; clamped to 30 when oversized
  const normalizedLegacy = normalizeImportedDiveJson({
    title: 'Legacy Dive',
    shufflePrompts: false,
    roundsPerGame: 0,
    prompts: largePrompts.slice(0, 3),
  });
  assert.ok(normalizedLegacy);
  assert.equal('shufflePrompts' in normalizedLegacy, false);
  assert.equal('roundsPerGame' in normalizedLegacy, false);

  const normalizedClamped = normalizeImportedDiveJson({
    title: 'Oversized Cap',
    roundsPerGame: 150,
    prompts: largePrompts,
  });
  assert.ok(normalizedClamped);
  assert.equal(normalizedClamped.roundsPerGame, MAX_DIVE_PROMPTS);

  // 45-prompt theme preserved; 120-prompt theme clamped to MAX_DIVE_PROMPTS (100)
  const fortyFive = Array.from({ length: 45 }, (_, i) => ({
    id: `big-${i + 1}`,
    prompt: `Big category ${i + 1}`,
    answers: [{ text: `Pick ${i + 1}`, tier: 'krillion' as const }],
  }));
  const normalized45 = normalizeImportedDiveJson({
    title: '45-Category Theme',
    shufflePrompts: true,
    roundsPerGame: 7,
    revealBestAfterRound: false,
    prompts: fortyFive,
  });
  assert.ok(normalized45);
  assert.equal(normalized45.prompts.length, 45);
  assert.equal(normalized45.revealBestAfterRound, false);

  const decoded45 = decodeDiveFallbackPayload(encodeDiveFallbackPayload(normalized45));
  assert.ok(decoded45);
  assert.equal(decoded45.prompts.length, 45);
  assert.equal(decoded45.revealBestAfterRound, false);
  assert.equal(decoded45.shufflePrompts, true);
  assert.equal(decoded45.roundsPerGame, 7);

  const oneTwenty = Array.from({ length: 120 }, (_, i) => ({
    id: `huge-${i + 1}`,
    prompt: `Huge category ${i + 1}`,
    answers: [{ text: `Pick ${i + 1}`, tier: 'schooler' as const }],
  }));
  const normalized120 = normalizeImportedDiveJson({
    title: '120-Category Theme',
    prompts: oneTwenty,
  });
  assert.ok(normalized120);
  assert.equal(normalized120.prompts.length, MAX_DIVE_PROMPTS);
}

console.log('✅ All CustomKrillion core engine tests passed!');
