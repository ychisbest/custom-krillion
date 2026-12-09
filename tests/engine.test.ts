import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { createBlankDiveConfig, WORD_PACKS, SCENARIO_TEMPLATES, REEL_PRESETS } from '../src/data/packs.ts';
import { VERTICAL_DECK_LIST, getVerticalDeck } from '../src/data/verticalDecks.ts';
import { renderDynamicOgPng } from '../worker/ogPng.ts';
import {
  decodeDiveFallbackPayload,
  deriveAutoDiveTitle,
  describeIncompletePrompt,
  encodeDiveFallbackPayload,
  MAX_DIVE_CONFIG_JSON_CHARS,
  MAX_DIVE_RAW_BODY_CHARS,
  normalizeImportedDiveJson,
  partitionPromptsForPublish,
} from '../src/lib/codec.ts';
import {
  damerauLevenshtein,
  matchGuessAgainstAnswers,
  normalizeGuess,
  parseBulkAnswers,
} from '../src/lib/matcher.ts';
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
assert.equal(classifyRouteGroup('/templates/classroom/'), 'template');
assert.equal(classifyRouteGroup('/medical-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/sports-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/geography-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/minecraft-krillion/'), 'vertical');
assert.equal(classifyRouteGroup('/about/'), 'legal');
assert.equal(classifyRouteGroup('/contact/'), 'legal');
assert.equal(classifyRouteGroup('/privacy-policy/'), 'legal');
assert.equal(classifyRouteGroup('/terms/'), 'legal');

// 10. Curated vertical decks structure & domain matcher checks
assert.equal(VERTICAL_DECK_LIST.length, 4);
for (const deck of VERTICAL_DECK_LIST) {
  assert.equal(deck.dive.prompts.length, 5, `${deck.id} must have 5 prompts`);
  for (const prompt of deck.dive.prompts) {
    assert.ok(prompt.answers.length >= 25, `${deck.id}/${prompt.id} must have >=25 answers`);
    assert.ok(prompt.answers.some((a) => a.tier === 'krillion'), `${deck.id}/${prompt.id} must have krillion tier`);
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
assert.equal(MAX_DIVE_CONFIG_JSON_CHARS, 131_072);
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

console.log('✅ All CustomKrillion core engine tests passed!');
