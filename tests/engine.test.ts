import assert from 'node:assert/strict';
import { WORD_PACKS, SCENARIO_TEMPLATES, REEL_PRESETS } from '../src/data/packs.ts';
import {
  decodeDiveFallbackPayload,
  encodeDiveFallbackPayload,
  normalizeImportedDiveJson,
} from '../src/lib/codec.ts';
import {
  damerauLevenshtein,
  matchGuessAgainstAnswers,
  normalizeGuess,
  parseBulkAnswers,
} from '../src/lib/matcher.ts';
import { computeMetersForTier, getDepthMilestone } from '../src/lib/types.ts';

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

console.log('✅ All CustomKrillion core engine tests passed!');
