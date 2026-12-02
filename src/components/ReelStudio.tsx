import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { REEL_PRESETS } from '../data/packs.ts';
import { trackEvent } from '../lib/analytics.ts';
import { abyssalAudio } from '../lib/audio.ts';
import {
  TIER_META,
  TIER_ORDER,
  getDepthMilestone,
  type RarityTier,
  type ReelAttempt,
  type ReelScene,
  type ReelScript,
} from '../lib/types.ts';
import { Icon } from './Icons.tsx';
import { TierSprite } from './PixelSprites.tsx';

export default function ReelStudio() {
  const uid = useId();
  const [script, setScript] = useState<ReelScript>(() => structuredClone(REEL_PRESETS[0].script));

  const [mode, setMode] = useState<'idle' | 'countdown' | 'performing' | 'cta_end'>('idle');
  const [countdownNum, setCountdownNum] = useState(3);
  const [sceneIdx, setSceneIdx] = useState(0);
  const [typedDisplay, setTypedDisplay] = useState('');
  const [bannerState, setBannerState] = useState<{
    kind: 'none' | 'no_echo' | 'hit';
    tier?: RarityTier;
    label?: string;
    note?: string;
  }>({ kind: 'none' });
  const [simDepth, setSimDepth] = useState(0);
  const [simScore, setSimScore] = useState(0);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef(false);

  useEffect(() => {
    return () => {
      abortRef.current = true;
    };
  }, []);

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  async function startAutoPerformance() {
    abortRef.current = false;
    setSimDepth(0);
    setSimScore(0);
    setTypedDisplay('');
    setBannerState({ kind: 'none' });
    setSceneIdx(0);
    setMode('countdown');
    trackEvent('reel_play', {
      scenes: script.scenes.length,
      speed: script.typingSpeed,
      safezone: script.showSafeZone,
    });

    for (const c of [3, 2, 1]) {
      if (abortRef.current) return;
      setCountdownNum(c);
      abyssalAudio.playTick();
      await sleep(750);
    }

    if (abortRef.current) return;
    setMode('performing');
    const charDelay = script.typingSpeed === 'fast' ? 52 : script.typingSpeed === 'dramatic' ? 115 : 78;

    let runningDepth = 0;
    let runningScore = 0;

    for (let s = 0; s < script.scenes.length; s++) {
      if (abortRef.current) return;
      setSceneIdx(s);
      setTypedDisplay('');
      setBannerState({ kind: 'none' });
      abyssalAudio.playSonarPing();
      await sleep(550);

      const scene = script.scenes[s];
      for (const att of scene.attempts) {
        if (abortRef.current) return;
        setBannerState({ kind: 'none' });
        setTypedDisplay('');
        await sleep(260);

        for (let i = 1; i <= att.typedText.length; i++) {
          if (abortRef.current) return;
          setTypedDisplay(att.typedText.slice(0, i));
          abyssalAudio.playKeyTap();
          await sleep(charDelay);
        }

        await sleep(260);
        if (abortRef.current) return;

        if (att.outcome === 'no_echo') {
          abyssalAudio.playNoEcho();
          setBannerState({ kind: 'no_echo', label: att.typedText });
          await sleep(980);
        } else {
          const tier = att.tier || 'krillion';
          abyssalAudio.playHit(tier);
          const gain = tier === 'krillion' ? 3840 : tier === 'deep_cut' ? 1950 : 880;
          const pts = TIER_META[tier].points;
          runningDepth += gain;
          runningScore += pts;
          setSimDepth(runningDepth);
          setSimScore(runningScore);
          setBannerState({
            kind: 'hit',
            tier,
            label: att.resolvedLabel || att.typedText.toUpperCase(),
            note: att.note,
          });
          await sleep(2100);
        }
      }
    }

    if (abortRef.current) return;
    setMode('cta_end');
    trackEvent('reel_complete', {
      scenes: script.scenes.length,
      speed: script.typingSpeed,
    });
  }

  function stopPerformance(userInitiated = true) {
    if (userInitiated && mode !== 'idle') {
      trackEvent('reel_stop', { scene_idx: sceneIdx + 1 });
    }
    abortRef.current = true;
    setMode('idle');
    setBannerState({ kind: 'none' });
    setTypedDisplay('');
  }

  function updateScene(idx: number, patch: Partial<ReelScene>) {
    setScript((prev) => {
      const next = structuredClone(prev);
      next.scenes[idx] = { ...next.scenes[idx], ...patch };
      return next;
    });
  }

  function updateAttempt(sIdx: number, aIdx: number, patch: Partial<ReelAttempt>) {
    setScript((prev) => {
      const next = structuredClone(prev);
      next.scenes[sIdx].attempts[aIdx] = { ...next.scenes[sIdx].attempts[aIdx], ...patch };
      return next;
    });
  }

  function addSuspenseAttempt(sIdx: number) {
    trackEvent('reel_edit_action', { action: 'add_suspense' });
    setScript((prev) => {
      const next = structuredClone(prev);
      next.scenes[sIdx].attempts.unshift({
        typedText: 'boring answer',
        outcome: 'no_echo',
      });
      return next;
    });
  }

  function addScene() {
    if (script.scenes.length >= 5) return;
    trackEvent('reel_edit_action', { action: 'add_scene' });
    setScript((prev) => ({
      ...prev,
      scenes: [
        ...prev.scenes,
        {
          id: `s-${Date.now()}`,
          prompt: 'When is our first meeting?',
          attempts: [
            {
              typedText: 'Thursday 7 PM!',
              outcome: 'hit',
              tier: 'krillion',
              resolvedLabel: 'THURSDAY 7 PM',
              note: 'Free snacks & zero experience required',
            },
          ],
        },
      ],
    }));
  }

  const activeScene = script.scenes[sceneIdx] || script.scenes[0];
  const milestone = getDepthMilestone(simDepth);
  const isCleanRecording = mode === 'performing' || mode === 'cta_end' || mode === 'countdown';

  return (
    <div class="ck-reel-layout">
      {/* Left Column: Director Script Sequencer */}
      <div class="ck-reel-controls">
        <div class="ck-preset-strip">
          <span class="ck-section-kicker">9:16 PROMO REEL PRESETS · TIKTOK &amp; CLUB PR</span>
          <div class="ck-preset-pills">
            {REEL_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                class="btn-quiet ck-btn-compact"
                onClick={() => {
                  stopPerformance(false);
                  trackEvent('reel_preset_select', { preset_id: p.id });
                  setScript(structuredClone(p.script));
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div class="ck-pixel-panel">
          <div class="ck-form-row-2">
            <div class="ck-field">
              <label for={`${uid}-rtitle`} class="ck-field-label">
                TOP HEADER LABEL
              </label>
              <input
                id={`${uid}-rtitle`}
                type="text"
                maxLength={40}
                value={script.title}
                onInput={(e) => setScript({ ...script, title: (e.currentTarget as HTMLInputElement).value })}
                class="ck-pixel-input"
              />
            </div>

            <div class="ck-field">
              <label for={`${uid}-rspeed`} class="ck-field-label">
                AUTO-TYPING CADENCE
              </label>
              <select
                id={`${uid}-rspeed`}
                value={script.typingSpeed}
                onChange={(e) => {
                  const speed = (e.currentTarget as HTMLSelectElement).value as ReelScript['typingSpeed'];
                  trackEvent('reel_edit_action', { action: 'speed' });
                  setScript({
                    ...script,
                    typingSpeed: speed,
                  });
                }}
                class="ck-pack-select"
              >
                <option value="fast">Snappy TikTok (52ms)</option>
                <option value="natural">Natural Human (78ms)</option>
                <option value="dramatic">Dramatic Suspense (115ms)</option>
              </select>
            </div>
          </div>

          <label class="ck-pref-row ck-pref-compact" for={`${uid}-safezone`}>
            <span class="ck-pref-copy">
              <span class="ck-pref-label">TikTok / Reels Safe-Zone Overlay</span>
              <span class="ck-pref-desc">Hides automatically during 3-2-1 screen recording</span>
            </span>
            <span class="ck-rocker">
              <input
                type="checkbox"
                id={`${uid}-safezone`}
                checked={script.showSafeZone}
                onChange={(e) => {
                  trackEvent('reel_edit_action', { action: 'safezone' });
                  setScript({ ...script, showSafeZone: (e.currentTarget as HTMLInputElement).checked });
                }}
              />
              <span class="ck-rocker-track">
                <span class="ck-rocker-thumb">{script.showSafeZone ? 'ON' : 'OFF'}</span>
              </span>
            </span>
          </label>
        </div>

        {/* Scripted Scenes */}
        <div class="ck-scenes-list">
          {script.scenes.map((sc, sIdx) => (
            <div key={sc.id} class="ck-prompt-card">
              <div class="ck-prompt-card-top">
                <span class="ck-round-badge">SCENE {sIdx + 1}</span>
                <div class="ck-prompt-card-tools">
                  {sc.attempts.length < 3 && (
                    <button type="button" class="btn-quiet ck-btn-compact" onClick={() => addSuspenseAttempt(sIdx)}>
                      + ADD “NO ECHO” BEAT
                    </button>
                  )}
                  {script.scenes.length > 1 && (
                    <button
                      type="button"
                      class="ck-icon-btn ck-danger-icon"
                      aria-label={`Remove Scene ${sIdx + 1}`}
                      onClick={() => {
                        trackEvent('reel_edit_action', { action: 'remove_scene' });
                        setScript({ ...script, scenes: script.scenes.filter((_, i) => i !== sIdx) });
                      }}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  )}
                </div>
              </div>

              <div class="ck-field">
                <label for={`${uid}-sp-${sc.id}`} class="ck-field-label">
                  ON-SCREEN PROMPT
                </label>
                <input
                  id={`${uid}-sp-${sc.id}`}
                  type="text"
                  maxLength={90}
                  value={sc.prompt}
                  onInput={(e) => updateScene(sIdx, { prompt: (e.currentTarget as HTMLInputElement).value })}
                  class="ck-pixel-input"
                />
              </div>

              {sc.attempts.map((att, aIdx) => (
                <div key={aIdx} class="ck-reel-attempt-row">
                  <label for={`${uid}-at-${sc.id}-${aIdx}`} class="visually-hidden">
                    Typed text for beat {aIdx + 1}
                  </label>
                  <input
                    id={`${uid}-at-${sc.id}-${aIdx}`}
                    type="text"
                    maxLength={48}
                    value={att.typedText}
                    onInput={(e) =>
                      updateAttempt(sIdx, aIdx, { typedText: (e.currentTarget as HTMLInputElement).value })
                    }
                    placeholder="What gets typed on screen..."
                    class="ck-pixel-input"
                  />
                  <label for={`${uid}-ao-${sc.id}-${aIdx}`} class="visually-hidden">
                    Outcome for beat {aIdx + 1}
                  </label>
                  <select
                    id={`${uid}-ao-${sc.id}-${aIdx}`}
                    value={att.outcome === 'no_echo' ? 'no_echo' : att.tier || 'krillion'}
                    onChange={(e) => {
                      const val = (e.currentTarget as HTMLSelectElement).value;
                      if (val === 'no_echo') {
                        updateAttempt(sIdx, aIdx, { outcome: 'no_echo' });
                      } else {
                        updateAttempt(sIdx, aIdx, {
                          outcome: 'hit',
                          tier: val as RarityTier,
                          resolvedLabel: att.typedText.toUpperCase(),
                        });
                      }
                    }}
                    class="ck-pack-select"
                  >
                    <option value="no_echo">Shake: “no echo” (Suspense)</option>
                    {TIER_ORDER.map((t) => (
                      <option key={t} value={t}>
                        Hit: {TIER_META[t].label}
                      </option>
                    ))}
                  </select>
                  {att.outcome === 'hit' && (
                    <>
                      <label for={`${uid}-an-${sc.id}-${aIdx}`} class="visually-hidden">
                        Caption popup note
                      </label>
                      <input
                        id={`${uid}-an-${sc.id}-${aIdx}`}
                        type="text"
                        maxLength={60}
                        value={att.note || ''}
                        onInput={(e) =>
                          updateAttempt(sIdx, aIdx, { note: (e.currentTarget as HTMLInputElement).value })
                        }
                        placeholder="Popup note (e.g. Free pizza Thu 7PM!)"
                        class="ck-pixel-input"
                      />
                    </>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>

        {/* Finale Promo CTA Card Settings */}
        <div class="ck-pixel-panel">
          <h3 class="ck-subhead">
            <Icon name="megaphone" size={16} /> FINALE PROMO CARD
          </h3>
          <div class="ck-field">
            <label for={`${uid}-ctah`} class="ck-field-label">
              HEADLINE
            </label>
            <input
              id={`${uid}-ctah`}
              type="text"
              maxLength={60}
              value={script.ctaHeadline}
              onInput={(e) => setScript({ ...script, ctaHeadline: (e.currentTarget as HTMLInputElement).value })}
              class="ck-pixel-input"
            />
          </div>
          <div class="ck-form-row-2">
            <div class="ck-field">
              <label for={`${uid}-ctas`} class="ck-field-label">
                DETAILS / TIME &amp; ROOM
              </label>
              <input
                id={`${uid}-ctas`}
                type="text"
                maxLength={70}
                value={script.ctaSubline}
                onInput={(e) => setScript({ ...script, ctaSubline: (e.currentTarget as HTMLInputElement).value })}
                class="ck-pixel-input"
              />
            </div>
            <div class="ck-field">
              <label for={`${uid}-ctag`} class="ck-field-label">
                HANDLE / URL TAG
              </label>
              <input
                id={`${uid}-ctag`}
                type="text"
                maxLength={40}
                value={script.ctaHandle}
                onInput={(e) => setScript({ ...script, ctaHandle: (e.currentTarget as HTMLInputElement).value })}
                class="ck-pixel-input"
              />
            </div>
          </div>
        </div>

        <div class="ck-maker-left-btns">
          <button type="button" class="btn-quiet" onClick={addScene}>
            + ADD SCENE ({script.scenes.length}/5)
          </button>
          {mode === 'idle' ? (
            <button type="button" class="btn-descend" onClick={startAutoPerformance}>
              3-2-1 AUTO-PLAY (RECORD)
            </button>
          ) : (
            <button type="button" class="btn-cyan" onClick={() => stopPerformance(true)}>
              STOP &amp; EDIT SCRIPT
            </button>
          )}
        </div>
      </div>

      {/* Right Column: Pure 9:16 Pixel-Ocean Recording Stage */}
      <div class="ck-reel-stage-wrap">
        <div
          ref={stageRef}
          class="ck-reel-stage-pixel"
          data-deep={simDepth > 1500 ? 'true' : 'false'}
          aria-label="9:16 Vertical Promo Reel Stage"
        >
          <div class="ds-crt" aria-hidden="true" />
          <div class="ck-reel-ruler" aria-hidden="true" />

          {mode === 'countdown' && (
            <div class="ck-reel-countdown">
              <span>{countdownNum}</span>
              <p>START PHONE SCREEN-RECORD NOW…</p>
            </div>
          )}

          {/* Top Notched HUD Pods */}
          <div class="ck-reel-hud">
            <div class="ds-pod ds-px">
              <div class="label">DEPTH</div>
              <div class="ds-depth-num">{simDepth.toLocaleString()}m</div>
            </div>
            <div class="ck-reel-hud-mid">
              <span class="ck-reel-tag">{script.title}</span>
              <span class="ck-reel-zone" style={{ color: milestone.accent }}>
                {milestone.zone.replace('THE ', '')}
              </span>
            </div>
            <div class="ds-pod ds-px ds-score-pod">
              <div class="label">SCORE</div>
              <div class="ds-score-num">{simScore}</div>
            </div>
          </div>

          {/* Mascot Buddy */}
          <div class={`ck-reel-mascot ${bannerState.tier === 'krillion' ? 'gold' : ''}`} aria-hidden="true">
            <TierSprite tier="krillion" gold={bannerState.tier === 'krillion'} size={44} glow />
          </div>

          {mode !== 'cta_end' ? (
            <div class="ck-reel-body">
              <div class="ds-card ds-px ck-reel-card">
                <div class="rnd">
                  PROMPT {sceneIdx + 1} OF {script.scenes.length}
                </div>
                <div class="prompt">{activeScene?.prompt}</div>
                <div class="hint">▼ rarer answers sink deeper ▼</div>
              </div>

              {bannerState.kind === 'no_echo' && (
                <div class="ck-reel-noecho">NO ECHO — TRY DEEPER</div>
              )}

              {bannerState.kind === 'hit' && bannerState.tier && (
                <div
                  class="ck-reel-hit-banner"
                  style={{ '--tc': TIER_META[bannerState.tier].color }}
                >
                  <TierSprite tier={bannerState.tier} size={52} glow />
                  <div class="tname">{TIER_META[bannerState.tier].label}</div>
                  <div class="tans">“{bannerState.label}”</div>
                  <div class="tpts">
                    <b>+{TIER_META[bannerState.tier].points} PTS</b>
                  </div>
                  {bannerState.note && <div class="ds-note-card ds-px ck-reel-note">{bannerState.note}</div>}
                </div>
              )}
            </div>
          ) : (
            <div class="ck-reel-finale-card ds-px">
              <div class="tname" style={{ color: '#ffd166' }}>
                ONE IN A KRILLION
              </div>
              <h3>{script.ctaHeadline}</h3>
              <p>{script.ctaSubline}</p>
              <span class="ck-reel-handle">{script.ctaHandle}</span>
            </div>
          )}

          {/* Bottom Pixel Input Dock Mockup */}
          {mode !== 'cta_end' && (
            <div class="ck-reel-dock">
              <div class="ck-reel-sonar">
                <div class="ds-sonar-scope">
                  <div class="ds-sweep" />
                  <div class="ds-time-digits">25</div>
                </div>
              </div>
              <div class={`ck-reel-input-box ${bannerState.kind === 'no_echo' ? 'ds-reject-shake' : ''}`}>
                <span>{typedDisplay || (mode === 'idle' ? activeScene?.attempts[0]?.typedText : '')}</span>
                <span class="ck-caret" aria-hidden="true" />
              </div>
              <span class="ck-reel-dive-pill">DIVE</span>
            </div>
          )}

          <span class="ck-reel-watermark" style={{ opacity: script.watermarkOpacity }}>
            customkrillion.com
          </span>

          {!isCleanRecording && script.showSafeZone && (
            <div class="ck-safezone-overlay" aria-hidden="true">
              <div class="ck-safezone-right">TikTok Icons Zone</div>
              <div class="ck-safezone-bottom">Caption &amp; Sound Bar Safe Zone</div>
            </div>
          )}
        </div>
        <p class="ck-reel-tip">
          Tip: Tap <strong>3-2-1 Auto-Play</strong>, swipe down iOS/Android Screen Recording, and trim the first second.
        </p>
      </div>
    </div>
  );
}
