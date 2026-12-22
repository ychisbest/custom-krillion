import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { createBlankDiveConfig, SCENARIO_TEMPLATES, WORD_PACKS } from '../data/packs.ts';
import { getVerticalDeck } from '../data/verticalDecks.ts';
import { trackEvent } from '../lib/analytics.ts';
import {
  attachDialogLightDismissFallback,
  copyTextSafe,
  exportDiveScoresCsv,
  findEditTokenForDive,
  formatVoiceOverSafeStatus,
  getOwnedDives,
  saveOwnedDive,
} from '../lib/clipboard.ts';
import {
  deriveAutoDiveTitle,
  describeIncompletePrompt,
  encodeDiveFallbackPayload,
  MAX_DIVE_PROMPTS,
  normalizeImportedDiveJson,
  partitionPromptsForPublish,
} from '../lib/codec.ts';
import { buildAiDeckPrompt, parseBulkAnswers, serializeAnswersToBulk } from '../lib/matcher.ts';
import { shouldAttachLineageAsParent } from '../lib/shareHelpers.ts';
import {
  TIER_META,
  TIER_ORDER,
  type AnswerEntry,
  type DiveConfig,
  type OwnedDiveRecord,
  type PromptConfig,
  type RarityTier,
  type TimerSeconds,
} from '../lib/types.ts';
import DivePlayer from './DivePlayer.tsx';
import { Icon, type IconName } from './Icons.tsx';
import { TierSprite } from './PixelSprites.tsx';

const DRAFT_STORAGE_KEY = 'ck_maker_draft_v1';

type MakerConfirmAction =
  | { kind: 'clear_answers'; promptIdx: number }
  | { kind: 'clear_all' };

interface UndoToastState {
  id: number;
  message: string;
  snapshot: DiveConfig;
  prevTemplateId: string;
  prevExpandedIdx: number | null;
  prevBulkDrafts: Record<string, string>;
  prevDirty: boolean;
  prevDirtyPromptIds: Record<string, boolean>;
  prevSamplePromptIds: Record<string, boolean>;
  prevEditingDiveId: string | null;
  prevEditingToken: string | null;
}

const SCENARIO_ICON: Record<string, IconName> = {
  'birthday-gift': 'gift',
  'club-pr': 'megaphone',
  'friends-1v1': 'users',
  classroom: 'graduation',
  fandom: 'sparkles',
  'year-in-review': 'sparkles',
};

interface Props {
  presetId?: string;
  initialPromptText?: string;
  onSwitchToReel?: () => void;
  onDraftChange?: (config: DiveConfig, diveId?: string | null) => void;
}

export default function MakerStudio({ presetId, initialPromptText, onSwitchToReel, onDraftChange }: Props) {
  const uid = useId();
  const [activeTemplateId, setActiveTemplateId] = useState<string>(() => presetId || 'blank');
  const [config, setConfig] = useState<DiveConfig>(() => {
    if (presetId) {
      const matched = SCENARIO_TEMPLATES.find((t) => t.id === presetId);
      if (matched) return structuredClone(matched.config);
    }
    return createBlankDiveConfig(1);
  });
  const [expandedPromptIdx, setExpandedPromptIdx] = useState<number | null>(0);
  const [showAllAnswersByPrompt, setShowAllAnswersByPrompt] = useState<Record<string, boolean>>({});
  const [editingNoteTarget, setEditingNoteTarget] = useState<{ promptId: string; ansIdx: number } | null>(null);
  const [editorTabByPrompt, setEditorTabByPrompt] = useState<Record<string, 'quick' | 'pro'>>({});
  const [bulkDrafts, setBulkDrafts] = useState<Record<string, string>>({});
  const [newAnsText, setNewAnsText] = useState<Record<string, string>>({});
  const [newAnsTier, setNewAnsTier] = useState<Record<string, RarityTier>>({});
  const [newAnsNote, setNewAnsNote] = useState<Record<string, string>>({});

  const [autoSaveLabel, setAutoSaveLabel] = useState('Ready');
  const [ownedDives, setOwnedDives] = useState<OwnedDiveRecord[]>([]);
  const [editingDiveId, setEditingDiveId] = useState<string | null>(null);
  const [editingToken, setEditingToken] = useState<string | null>(null);
  const [exportingCsvId, setExportingCsvId] = useState<string | null>(null);
  const [ownedCsvStatus, setOwnedCsvStatus] = useState('');

  const [publishing, setPublishing] = useState(false);
  const publishInFlightRef = useRef(false);
  const [publishedUrl, setPublishedUrl] = useState('');
  const [privateEditUrl, setPrivateEditUrl] = useState('');
  const [publishStorage, setPublishStorage] = useState<'d1' | 'fallback_hash'>('d1');
  const [publishFallbackReason, setPublishFallbackReason] = useState('');
  const [publishError, setPublishError] = useState('');
  const [incompleteRoundIndices, setIncompleteRoundIndices] = useState<number[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState('');

  const [previewOpen, setPreviewOpen] = useState(false);
  const [hasDirtyEdits, setHasDirtyEdits] = useState(false);
  const [dirtyPromptIds, setDirtyPromptIds] = useState<Record<string, boolean>>({});
  const [samplePromptIds, setSamplePromptIds] = useState<Record<string, boolean>>(() => {
    if (presetId) {
      const matched = SCENARIO_TEMPLATES.find((t) => t.id === presetId);
      if (matched) return Object.fromEntries(matched.config.prompts.map((p) => [p.id, true]));
    }
    return {};
  });
  const [confirmAction, setConfirmAction] = useState<MakerConfirmAction | null>(null);
  const [selectResetSeq, setSelectResetSeq] = useState(0);
  const [canNativeShare, setCanNativeShare] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [undoToast, setUndoToast] = useState<UndoToastState | null>(null);
  const [lastUndoBackup, setLastUndoBackup] = useState<UndoToastState | null>(null);
  const [toastLiveText, setToastLiveText] = useState('');
  const [aiPromptCopiedId, setAiPromptCopiedId] = useState<string | null>(null);
  const [hostProbeVoted, setHostProbeVoted] = useState(false);
  const shareDialogRef = useRef<HTMLDialogElement | null>(null);
  const confirmDialogRef = useRef<HTMLDialogElement | null>(null);
  const confirmedGuardRef = useRef(false);
  const toastRef = useRef<HTMLDivElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const toastRemainingRef = useRef<number>(6000);
  const toastStartedAtRef = useRef<number>(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const errorBannerRef = useRef<HTMLDivElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const bottomBarRef = useRef<HTMLDivElement | null>(null);
  const [stickyBarVisible, setStickyBarVisible] = useState(false);
  const firstEditAtRef = useRef<number | null>(null);
  const openLiveAfterPublishRef = useRef<boolean>(false);
  const templateDrawerRef = useRef<HTMLDetailsElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const updateStickyVisibility = () => {
      const formEl = formRef.current;
      if (!formEl) {
        setStickyBarVisible(false);
        return;
      }
      const vh = window.innerHeight || 800;
      const formRect = formEl.getBoundingClientRect();
      const pubEl = bottomBarRef.current;
      const pubRect = pubEl ? pubEl.getBoundingClientRect() : null;
      const formInView = formRect.top < vh - 140 && formRect.bottom > 110;
      const mainPublishVisible = pubRect ? pubRect.top < vh - 24 && pubRect.bottom > 40 : false;
      setStickyBarVisible(formInView && !mainPublishVisible);
    };

    updateStickyVisibility();
    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(updateStickyVisibility, {
        threshold: [0, 0.05, 0.25, 0.5, 1],
      });
      if (formRef.current) io.observe(formRef.current);
      if (bottomBarRef.current) io.observe(bottomBarRef.current);
    }
    window.addEventListener('scroll', updateStickyVisibility, { passive: true });
    window.addEventListener('resize', updateStickyVisibility, { passive: true });
    return () => {
      io?.disconnect();
      window.removeEventListener('scroll', updateStickyVisibility);
      window.removeEventListener('resize', updateStickyVisibility);
    };
  }, []);

  function markFirstEdit(field: string) {
    if (firstEditAtRef.current === null) {
      firstEditAtRef.current = performance.now();
      trackEvent('maker_first_edit', { field });
    }
  }

  function clearSampleFlag(promptId?: string) {
    if (!promptId) return;
    setSamplePromptIds((prev) => {
      if (!prev[promptId]) return prev;
      const next = { ...prev };
      delete next[promptId];
      return next;
    });
  }

  function markDirty(promptId?: string) {
    setHasDirtyEdits(true);
    if (promptId) {
      setDirtyPromptIds((prev) => (prev[promptId] ? prev : { ...prev, [promptId]: true }));
      clearSampleFlag(promptId);
    }
  }

  useEffect(() => {
    setCanNativeShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function');
    setOwnedDives(getOwnedDives());
    if (shareDialogRef.current) {
      attachDialogLightDismissFallback(shareDialogRef.current);
    }
    if (confirmDialogRef.current) {
      attachDialogLightDismissFallback(confirmDialogRef.current);
    }

    const url = new URL(window.location.href);
    const qDeck = url.searchParams.get('deck');
    const qPack = url.searchParams.get('pack');
    const qPreset = url.searchParams.get('preset') || url.searchParams.get('template');
    const qBlank = url.searchParams.get('blank');
    const qPrompt = url.searchParams.get('prompt') || initialPromptText;
    const qTitle = (url.searchParams.get('title') || '').trim().slice(0, 64);
    const qTimerRaw = url.searchParams.get('timer');
    const parsedTimer: TimerSeconds | null =
      qTimerRaw === '0'
        ? 0
        : qTimerRaw === '15'
          ? 15
          : qTimerRaw === '25'
            ? 25
            : qTimerRaw === '40'
              ? 40
              : qTimerRaw === '60'
                ? 60
                : null;
    const editId = url.searchParams.get('edit');
    const token = url.searchParams.get('token') || (editId ? findEditTokenForDive(editId) : null);

    if (editId && token) {
      if (url.searchParams.has('token')) {
        url.searchParams.delete('token');
        try {
          window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
        } catch {}
      }
      loadRemoteDiveForEdit(editId, token);
      return;
    }

    if (qPreset === 'blank' || qBlank === '1') {
      const blankCfg = createBlankDiveConfig(1);
      if (qTitle) blankCfg.title = qTitle;
      if (parsedTimer !== null) blankCfg.timerSeconds = parsedTimer;
      if (qPrompt) blankCfg.prompts[0].prompt = qPrompt;
      setConfig(blankCfg);
      setActiveTemplateId('blank');
      setExpandedPromptIdx(0);
      setBulkDrafts({});
      setShowAllAnswersByPrompt({});
      setEditingNoteTarget(null);
      setHasDirtyEdits(Boolean(qTitle || qPrompt || parsedTimer !== null));
      setDirtyPromptIds(qPrompt ? { [blankCfg.prompts[0].id]: true } : {});
      setSamplePromptIds({});
      setAutoSaveLabel(qTitle ? `Blank deck: ${qTitle}` : 'Blank 1-round deck');
      return;
    }

    if (qPreset) {
      const matchedTpl = SCENARIO_TEMPLATES.find((t) => t.id === qPreset);
      if (matchedTpl) {
        setConfig(structuredClone(matchedTpl.config));
        setActiveTemplateId(matchedTpl.id);
        setExpandedPromptIdx(0);
        setBulkDrafts({});
        setShowAllAnswersByPrompt({});
        setEditingNoteTarget(null);
        setHasDirtyEdits(false);
        setDirtyPromptIds({});
        setSamplePromptIds(Object.fromEntries(matchedTpl.config.prompts.map((item) => [item.id, true])));
        setAutoSaveLabel(`Loaded ${matchedTpl.title}`);
        trackEvent('maker_template_select', { template_id: matchedTpl.id, via: 'url_preset' });
        return;
      }
    }

    if (qDeck) {
      const deck = getVerticalDeck(qDeck);
      if (deck) {
        setConfig(structuredClone(deck.dive));
        setExpandedPromptIdx(0);
        setBulkDrafts({});
        setShowAllAnswersByPrompt({});
        setEditingNoteTarget(null);
        setHasDirtyEdits(true);
        setDirtyPromptIds(Object.fromEntries(deck.dive.prompts.map((item) => [item.id, true])));
        setSamplePromptIds({});
        setAutoSaveLabel(`Loaded ${deck.shortLabel}`);
        trackEvent('maker_deck_clone', { deck: deck.id });
        return;
      }
    }

    if (qPack) {
      const pack = WORD_PACKS.find((p) => p.id === qPack);
      if (pack) {
        const clonedId = `p-${Date.now()}`;
        setConfig({
          title: `${pack.title} · Custom Krillion`,
          subtitle: pack.description,
          creatorName: 'Diver',
          timerSeconds: 25,
          defaultMatchMode: 'smart',
          revealBestAfterRound: true,
          prompts: [
            {
              id: clonedId,
              prompt: pack.prompt,
              matchMode: 'smart',
              packId: pack.id,
              answers: structuredClone(pack.answers),
            },
          ],
        });
        setExpandedPromptIdx(0);
        setHasDirtyEdits(true);
        setDirtyPromptIds({ [clonedId]: true });
        setSamplePromptIds({});
        return;
      }
    }

    if (qPrompt || qTitle || parsedTimer !== null) {
      setConfig((prev) => {
        const next = structuredClone(prev);
        if (qTitle) next.title = qTitle;
        if (parsedTimer !== null) next.timerSeconds = parsedTimer;
        if (qPrompt) {
          next.prompts[0].prompt = qPrompt;
          setDirtyPromptIds({ [next.prompts[0].id]: true });
        }
        return next;
      });
      setHasDirtyEdits(true);
      return;
    }

    if (!presetId) {
      try {
        const saved = localStorage.getItem(DRAFT_STORAGE_KEY);
        if (saved) {
          const parsed = normalizeImportedDiveJson(JSON.parse(saved), { allowEmptyDraft: true });
          if (parsed) {
            setConfig(parsed);
            if (parsed.prompts.some((item) => item.id.startsWith('blank-'))) {
              setActiveTemplateId('blank');
            }
            setHasDirtyEdits(true);
            setDirtyPromptIds(Object.fromEntries(parsed.prompts.map((item) => [item.id, true])));
            setAutoSaveLabel('Restored draft');
          }
        }
      } catch {}
    }
  }, [presetId, initialPromptText]);

  useEffect(() => {
    onDraftChange?.(config, editingDiveId);
    if (!hasDirtyEdits) return;
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(config));
        setAutoSaveLabel('Draft saved');
      } catch {}
    }, 300);
    return () => window.clearTimeout(timer);
  }, [config, hasDirtyEdits, editingDiveId]);

  async function loadRemoteDiveForEdit(id: string, token: string) {
    try {
      const res = await fetch(`/api/dives/${encodeURIComponent(id)}`);
      const data = (await res.json()) as { ok?: boolean; dive?: { config?: unknown } };
      if (data.ok && data.dive?.config) {
        const parsed = normalizeImportedDiveJson(data.dive.config);
        if (parsed) {
          setConfig(parsed);
          setExpandedPromptIdx(0);
          setEditingNoteTarget(null);
          setIncompleteRoundIndices([]);
          setPublishError('');
          setPublishStorage('d1');
          setPublishFallbackReason('');
          saveOwnedDive({
            id,
            title: parsed.title,
            editToken: token,
            createdAt: new Date().toISOString(),
          });
          setOwnedDives(getOwnedDives());
          setEditingDiveId(id);
          setEditingToken(token);
          setHasDirtyEdits(true);
          setDirtyPromptIds(Object.fromEntries(parsed.prompts.map((item) => [item.id, true])));
          setSamplePromptIds({});
          setAutoSaveLabel(`Editing /d/${id}/`);
        }
      }
    } catch {}
  }

  async function handleExportOwnedCsv(id: string, token: string) {
    if (exportingCsvId) return;
    setExportingCsvId(id);
    setOwnedCsvStatus(`Exporting /d/${id}/ scores…`);
    const res = await exportDiveScoresCsv(id, token);
    setExportingCsvId(null);
    if (res.ok) {
      setOwnedCsvStatus(
        formatVoiceOverSafeStatus(
          res.count > 0
            ? `Exported ${res.count.toLocaleString()} scores for /d/${id}/`
            : `Downloaded CSV for /d/${id}/ (0 scores yet)`
        )
      );
      trackEvent('creator_csv_export', {
        dive_id: id,
        placement: 'maker_owned',
        total_scores: res.count,
        has_scores: res.count > 0,
      });
    } else {
      setOwnedCsvStatus(formatVoiceOverSafeStatus(res.error || `Failed to export /d/${id}/ CSV.`));
    }
  }

  function resetWorkspaceDraft(
    nextTemplateId: string,
    nextConfig: DiveConfig,
    statusLabel: string,
    nextSampleIds: Record<string, boolean> = {}
  ) {
    setActiveTemplateId(nextTemplateId);
    setEditingDiveId(null);
    setEditingToken(null);
    setBulkDrafts({});
    setNewAnsText({});
    setNewAnsNote({});
    setNewAnsTier({});
    setShowAllAnswersByPrompt({});
    setExpandedPromptIdx(0);
    setEditingNoteTarget(null);
    setIncompleteRoundIndices([]);
    setPublishError('');
    setPublishStorage('d1');
    setPublishFallbackReason('');
    setPreviewOpen(false);
    setHasDirtyEdits(false);
    setDirtyPromptIds({});
    setSamplePromptIds(nextSampleIds);
    setSelectResetSeq((s) => s + 1);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (templateDrawerRef.current) templateDrawerRef.current.open = false;
    try {
      localStorage.removeItem(DRAFT_STORAGE_KEY);
    } catch {}
    setConfig(nextConfig);
    setAutoSaveLabel(statusLabel);
  }

  function clearUndoTimer() {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
  }

  function hideUndoPopover() {
    const el = toastRef.current as (HTMLDivElement & { hidePopover?: () => void }) | null;
    if (!el) return;
    try {
      if (el.matches(':popover-open')) {
        el.hidePopover?.();
      }
    } catch {}
  }

  function dismissUndoToast() {
    clearUndoTimer();
    hideUndoPopover();
    setUndoToast(null);
  }

  function startUndoTimer(durationMs = 6000) {
    clearUndoTimer();
    toastRemainingRef.current = durationMs;
    toastStartedAtRef.current = performance.now();
    toastTimerRef.current = window.setTimeout(() => {
      dismissUndoToast();
    }, durationMs);
  }

  function pauseUndoTimer() {
    if (toastTimerRef.current === null) return;
    const elapsed = Math.max(0, performance.now() - toastStartedAtRef.current);
    toastRemainingRef.current = Math.max(1200, toastRemainingRef.current - elapsed);
    clearUndoTimer();
  }

  function resumeUndoTimer() {
    if (!undoToast) return;
    startUndoTimer(Math.max(1200, toastRemainingRef.current));
  }

  function triggerUndoToast(message: string) {
    const entry: UndoToastState = {
      id: Date.now(),
      message,
      snapshot: structuredClone(config),
      prevTemplateId: activeTemplateId,
      prevExpandedIdx: expandedPromptIdx,
      prevBulkDrafts: { ...bulkDrafts },
      prevDirty: hasDirtyEdits,
      prevDirtyPromptIds: { ...dirtyPromptIds },
      prevSamplePromptIds: { ...samplePromptIds },
      prevEditingDiveId: editingDiveId,
      prevEditingToken: editingToken,
    };
    setLastUndoBackup(entry);
    if (confirmDialogRef.current?.open || shareDialogRef.current?.open) {
      dismissUndoToast();
      return;
    }
    setUndoToast(entry);
    setToastLiveText(`${message}. Undo available.`);
    try {
      (navigator as { ariaNotify?: (msg: string) => void }).ariaNotify?.(`${message}. Undo button available.`);
    } catch {}
    startUndoTimer(6000);
    window.requestAnimationFrame(() => {
      const el = toastRef.current as (HTMLDivElement & { showPopover?: () => void }) | null;
      if (!el || confirmDialogRef.current?.open || shareDialogRef.current?.open) return;
      try {
        if (!el.matches(':popover-open')) {
          el.showPopover?.();
        }
      } catch {}
    });
  }

  function performUndo(entry: UndoToastState | null = undoToast || lastUndoBackup) {
    if (!entry) return;
    dismissUndoToast();
    setLastUndoBackup(null);
    setConfig(structuredClone(entry.snapshot));
    setActiveTemplateId(entry.prevTemplateId);
    setExpandedPromptIdx(
      entry.prevExpandedIdx === null
        ? null
        : Math.min(entry.prevExpandedIdx, Math.max(0, entry.snapshot.prompts.length - 1))
    );
    setBulkDrafts(entry.prevBulkDrafts);
    setHasDirtyEdits(entry.prevDirty);
    setDirtyPromptIds(entry.prevDirtyPromptIds);
    setSamplePromptIds(entry.prevSamplePromptIds);
    setEditingDiveId(entry.prevEditingDiveId);
    setEditingToken(entry.prevEditingToken);
    setIncompleteRoundIndices([]);
    setPublishError('');
    setEditingNoteTarget(null);
    setSelectResetSeq((s) => s + 1);
    setAutoSaveLabel('Restored previous draft');
  }

  useEffect(() => {
    return () => {
      clearUndoTimer();
    };
  }, []);

  function performApplyScenarioTemplate(templateId: string) {
    const found = SCENARIO_TEMPLATES.find((t) => t.id === templateId);
    if (!found) return;
    markFirstEdit('template');
    trackEvent('maker_template_select', { template_id: templateId });
    if (templateDrawerRef.current) {
      templateDrawerRef.current.open = false;
    }
    const nextSamples = Object.fromEntries(found.config.prompts.map((item) => [item.id, true]));
    resetWorkspaceDraft(found.id, structuredClone(found.config), `Loaded ${found.title}`, nextSamples);
    const firstPromptId = found.config.prompts[0]?.id;
    if (firstPromptId) {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          document
            .getElementById(`${uid}-round-${firstPromptId}`)
            ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      });
    }
  }

  function performStartBlank() {
    markFirstEdit('start_blank');
    trackEvent('maker_template_select', { template_id: 'blank' });
    resetWorkspaceDraft('blank', createBlankDiveConfig(1), 'Blank 1-round deck');
    window.requestAnimationFrame(() => {
      titleInputRef.current?.focus({ preventScroll: true });
    });
  }

  function hasEnteredCustomContent() {
    return (
      Boolean(config.title.trim()) ||
      config.prompts.some((p) => Boolean(p.prompt.trim()) || p.answers.length > 0)
    );
  }

  function handleStartBlank() {
    if (hasDirtyEdits && hasEnteredCustomContent()) {
      triggerUndoToast(`Switched from “${config.title || 'draft'}” to blank 1-round deck`);
    }
    performStartBlank();
  }

  function applyScenarioTemplate(templateId: string) {
    const found = SCENARIO_TEMPLATES.find((t) => t.id === templateId);
    if (!found) return;
    if (hasDirtyEdits && hasEnteredCustomContent()) {
      triggerUndoToast(`Loaded “${found.title}” template`);
    }
    performApplyScenarioTemplate(found.id);
  }

  function updatePrompt(idx: number, patch: Partial<PromptConfig>) {
    setIncompleteRoundIndices([]);
    setPublishError('');
    setConfig((prev) => {
      const next = structuredClone(prev);
      next.prompts[idx] = { ...next.prompts[idx], ...patch };
      return next;
    });
  }

  function togglePromptExpanded(idx: number) {
    setExpandedPromptIdx((cur) => (cur === idx ? null : idx));
    setEditingNoteTarget(null);
  }

  function focusPromptRound(
    idx: number,
    targetField: 'prompt' | 'answer' = 'prompt',
    sourcePrompts: PromptConfig[] = config.prompts
  ) {
    const p = sourcePrompts[idx];
    if (!p) return;
    setExpandedPromptIdx(idx);
    setEditingNoteTarget(null);
    const mode = editorTabByPrompt[p.id] || 'quick';
    const inputId =
      targetField === 'answer'
        ? mode === 'quick'
          ? `${uid}-bulk-${p.id}`
          : `${uid}-newa-${p.id}`
        : `${uid}-q-${p.id}`;

    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const cardEl = document.getElementById(`${uid}-round-${p.id}`);
        cardEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const fieldEl = document.getElementById(inputId) as HTMLInputElement | HTMLTextAreaElement | null;
        fieldEl?.focus({ preventScroll: true });
      });
    });
  }

  function commitPendingQuickAnswers(sourceConfig: DiveConfig): DiveConfig {
    let changed = false;
    const dirtiedIds: Record<string, boolean> = {};
    const nextPrompts = sourceConfig.prompts.map((p) => {
      let nextAnswers = p.answers;
      let promptChanged = false;
      const rawBulk = (bulkDrafts[p.id] || '').trim();
      if (nextAnswers.length === 0 && rawBulk) {
        const parsedBulk = parseBulkAnswers(rawBulk);
        if (parsedBulk.length > 0) {
          nextAnswers = parsedBulk;
          promptChanged = true;
        }
      }
      const pendingText = (newAnsText[p.id] || '').trim();
      if (pendingText) {
        const tier = newAnsTier[p.id] || 'rare';
        const note = (newAnsNote[p.id] || '').trim().slice(0, 60);
        nextAnswers = [
          { text: pendingText, tier, ...(note ? { note } : {}) },
          ...nextAnswers.filter((a) => a.text.toLowerCase() !== pendingText.toLowerCase()),
        ];
        promptChanged = true;
      }
      if (!promptChanged) return p;
      changed = true;
      dirtiedIds[p.id] = true;
      return { ...p, answers: nextAnswers };
    });

    if (!changed) return sourceConfig;

    const nextConfig: DiveConfig = { ...sourceConfig, prompts: nextPrompts };
    markFirstEdit('answer_add');
    setHasDirtyEdits(true);
    setConfig(nextConfig);
    setDirtyPromptIds((prev) => ({ ...prev, ...dirtiedIds }));
    setSamplePromptIds((prev) => {
      const next = { ...prev };
      for (const k of Object.keys(dirtiedIds)) {
        delete next[k];
      }
      return next;
    });
    setNewAnsText((prev) => {
      const next = { ...prev };
      for (const p of sourceConfig.prompts) {
        if ((next[p.id] || '').trim()) next[p.id] = '';
      }
      return next;
    });
    setNewAnsNote((prev) => {
      const next = { ...prev };
      for (const p of sourceConfig.prompts) {
        if ((newAnsText[p.id] || '').trim()) next[p.id] = '';
      }
      return next;
    });
    setBulkDrafts((prev) => {
      const next = { ...prev };
      for (const p of nextPrompts) {
        if (next[p.id] !== undefined && (newAnsText[p.id] || '').trim()) {
          next[p.id] = serializeAnswersToBulk(p.answers);
        }
      }
      return next;
    });
    return nextConfig;
  }

  function performLoadPackIntoPrompt(promptIdx: number, packId: string) {
    const pack = WORD_PACKS.find((p) => p.id === packId);
    if (!pack || !config.prompts[promptIdx]) return;
    markFirstEdit('pack');
    trackEvent('maker_pack_load', { pack_id: packId, round_idx: promptIdx + 1 });
    const pid = config.prompts[promptIdx].id;
    const answers = structuredClone(pack.answers);
    updatePrompt(promptIdx, {
      prompt: pack.prompt,
      packId: pack.id,
      openJudge: false,
      answers,
    });
    setBulkDrafts((prev) => ({ ...prev, [pid]: serializeAnswersToBulk(answers) }));
    setEditingNoteTarget(null);
    setPublishError('');
    setHasDirtyEdits(true);
    setDirtyPromptIds((prev) => ({ ...prev, [pid]: false }));
    clearSampleFlag(pid);
  }

  function loadPackIntoPrompt(promptIdx: number, packId: string) {
    if (!packId) return;
    const pack = WORD_PACKS.find((p) => p.id === packId);
    const target = config.prompts[promptIdx];
    if (!pack || !target) return;
    if (target.answers.length > 0 && dirtyPromptIds[target.id]) {
      triggerUndoToast(`Replaced Round ${promptIdx + 1} with “${pack.title}”`);
    }
    performLoadPackIntoPrompt(promptIdx, pack.id);
  }

  function addPromptCard() {
    if (config.prompts.length >= MAX_DIVE_PROMPTS) return;
    markFirstEdit('round_add');
    markDirty();
    setIncompleteRoundIndices([]);
    setPublishError('');
    const newId = `blank-${Date.now()}-${config.prompts.length + 1}`;
    const nextIdx = config.prompts.length;
    const nextRound: PromptConfig = {
      id: newId,
      prompt: '',
      matchMode: config.defaultMatchMode || 'smart',
      answers: [],
    };
    setConfig((prev) => ({
      ...prev,
      prompts: [...prev.prompts, nextRound],
    }));
    setExpandedPromptIdx(nextIdx);
    setEditingNoteTarget(null);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const cardEl = document.getElementById(`${uid}-round-${newId}`);
        cardEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        const qInput = document.getElementById(`${uid}-q-${newId}`) as HTMLInputElement | null;
        qInput?.focus({ preventScroll: true });
      });
    });
  }

  function addPackPromptCard(packId: string) {
    if (!packId || config.prompts.length >= MAX_DIVE_PROMPTS) return;
    const pack = WORD_PACKS.find((w) => w.id === packId);
    if (!pack) return;
    const newId = `p-${Date.now()}-${config.prompts.length + 1}`;
    const nextIdx = config.prompts.length;
    markFirstEdit('round_add_pack');
    markDirty();
    setIncompleteRoundIndices([]);
    setPublishError('');
    trackEvent('maker_pack_load', { pack_id: pack.id, round_idx: nextIdx + 1, via: 'add_from_pack' });
    const answers = structuredClone(pack.answers);
    setConfig((prev) => ({
      ...prev,
      prompts: [
        ...prev.prompts,
        {
          id: newId,
          prompt: pack.prompt,
          matchMode: config.defaultMatchMode || 'smart',
          packId: pack.id,
          answers,
        },
      ],
    }));
    setBulkDrafts((prev) => ({ ...prev, [newId]: serializeAnswersToBulk(answers) }));
    setDirtyPromptIds((prev) => ({ ...prev, [newId]: false }));
    setExpandedPromptIdx(nextIdx);
    setEditingNoteTarget(null);
    setSelectResetSeq((s) => s + 1);
  }

  function performRemovePromptCard(idx: number) {
    if (config.prompts.length <= 1) return;
    markFirstEdit('round_delete');
    markDirty();
    setIncompleteRoundIndices([]);
    setPublishError('');
    const removedId = config.prompts[idx]?.id;
    const nextLen = config.prompts.length - 1;
    setConfig((prev) => ({
      ...prev,
      prompts: prev.prompts.filter((_, i) => i !== idx),
    }));
    if (removedId) {
      setDirtyPromptIds((prev) => {
        const next = { ...prev };
        delete next[removedId];
        return next;
      });
    }
    setEditingNoteTarget(null);
    setExpandedPromptIdx((cur) => {
      if (cur === null) return null;
      if (cur >= nextLen) return Math.max(0, nextLen - 1);
      if (cur > idx) return Math.max(0, cur - 1);
      return cur;
    });
  }

  function removePromptCard(idx: number) {
    if (config.prompts.length <= 1) return;
    const target = config.prompts[idx];
    if (target && (target.answers.length > 0 || target.prompt.trim())) {
      triggerUndoToast(`Removed Round ${idx + 1}${target.prompt ? ` (“${target.prompt.slice(0, 28)}”)` : ''}`);
    }
    performRemovePromptCard(idx);
  }

  function movePromptCard(idx: number, dir: -1 | 1) {
    const target = idx + dir;
    if (target < 0 || target >= config.prompts.length) return;
    markFirstEdit('round_move');
    markDirty();
    setConfig((prev) => {
      const next = structuredClone(prev);
      const [item] = next.prompts.splice(idx, 1);
      next.prompts.splice(target, 0, item);
      return next;
    });
    setExpandedPromptIdx((cur) => {
      if (cur === idx) return target;
      if (cur === target) return idx;
      return cur;
    });
  }

  function addSingleAnswer(promptIdx: number) {
    const p = config.prompts[promptIdx];
    const text = (newAnsText[p.id] || '').trim();
    if (!text) return;
    markFirstEdit('answer_add');
    markDirty(p.id);
    const tier = newAnsTier[p.id] || 'rare';
    const note = (newAnsNote[p.id] || '').trim().slice(0, 60);
    const nextAnswers: AnswerEntry[] = [
      { text, tier, ...(note ? { note } : {}) },
      ...p.answers.filter((a) => a.text.toLowerCase() !== text.toLowerCase()),
    ];
    updatePrompt(promptIdx, { answers: nextAnswers });
    setBulkDrafts((prev) =>
      prev[p.id] !== undefined ? { ...prev, [p.id]: serializeAnswersToBulk(nextAnswers) } : prev
    );
    setPublishError('');
    setNewAnsText((prev) => ({ ...prev, [p.id]: '' }));
    setNewAnsNote((prev) => ({ ...prev, [p.id]: '' }));
    setEditingNoteTarget(null);
  }

  function promoteAnswerToKrillion(promptIdx: number, ansIdx: number) {
    const p = config.prompts[promptIdx];
    if (!p || !p.answers[ansIdx]) return;
    markFirstEdit('answer_tier');
    markDirty(p.id);
    const curTier = p.answers[ansIdx].tier;
    const nextTier: RarityTier = curTier === 'krillion' ? 'rare' : 'krillion';
    const nextAnswers = p.answers.map((a, i) => (i === ansIdx ? { ...a, tier: nextTier } : a));
    updatePrompt(promptIdx, { answers: nextAnswers });
    setBulkDrafts((prev) => ({ ...prev, [p.id]: serializeAnswersToBulk(nextAnswers) }));
  }

  async function copyAiPromptForRound(promptIdx: number) {
    const p = config.prompts[promptIdx];
    if (!p) return;
    const q = p.prompt.trim() || config.title.trim() || 'Name an inside joke or favorite spot from our group';
    const promptStr = buildAiDeckPrompt(q);
    const ok = await copyTextSafe(promptStr);
    trackEvent('maker_ai_prompt_copy', { round_idx: promptIdx, ok });
    if (ok) {
      setAiPromptCopiedId(p.id);
      window.setTimeout(() => {
        setAiPromptCopiedId((cur) => (cur === p.id ? null : cur));
      }, 2200);
    }
  }

  function cycleAnswerTier(promptIdx: number, ansIdx: number) {
    markFirstEdit('answer_tier');
    const p = config.prompts[promptIdx];
    markDirty(p.id);
    const cur = p.answers[ansIdx];
    const nextTier = TIER_ORDER[(TIER_ORDER.indexOf(cur.tier) + 1) % TIER_ORDER.length];
    const nextAnswers = p.answers.map((a, i) => (i === ansIdx ? { ...a, tier: nextTier } : a));
    updatePrompt(promptIdx, { answers: nextAnswers });
  }

  function updateAnswerNote(promptIdx: number, ansIdx: number, note: string) {
    markFirstEdit('answer_note');
    const p = config.prompts[promptIdx];
    markDirty(p.id);
    const nextAnswers = p.answers.map((a, i) =>
      i === ansIdx ? { ...a, note: note.slice(0, 60) || undefined } : a
    );
    updatePrompt(promptIdx, { answers: nextAnswers });
  }

  function removeAnswer(promptIdx: number, ansIdx: number) {
    const p = config.prompts[promptIdx];
    if (p.answers.length === 0) return;
    markFirstEdit('answer_remove');
    markDirty(p.id);
    const nextAnswers = p.answers.filter((_, i) => i !== ansIdx);
    updatePrompt(promptIdx, { answers: nextAnswers });
    setBulkDrafts((prev) =>
      prev[p.id] !== undefined ? { ...prev, [p.id]: serializeAnswersToBulk(nextAnswers) } : prev
    );
    if (editingNoteTarget?.promptId === p.id && editingNoteTarget.ansIdx === ansIdx) {
      setEditingNoteTarget(null);
    }
  }

  useLayoutEffect(() => {
    const dlg = confirmDialogRef.current;
    if (!dlg) return;
    if (confirmAction !== null) {
      dismissUndoToast();
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [confirmAction]);

  function cancelConfirmDialog() {
    confirmedGuardRef.current = true;
    setConfirmAction(null);
    if (confirmDialogRef.current?.open) {
      confirmDialogRef.current.close();
    }
  }

  function openClearAnswersDialog(promptIdx: number) {
    const p = config.prompts[promptIdx];
    if (!p || p.answers.length === 0) return;
    dismissUndoToast();
    confirmedGuardRef.current = false;
    setConfirmAction({ kind: 'clear_answers', promptIdx });
  }

  function confirmClearRoundAnswers(promptIdx: number) {
    const p = config.prompts[promptIdx];
    if (!p) return;
    const clearedCount = p.answers.length;
    markFirstEdit('answer_clear_all');
    markDirty(p.id);
    updatePrompt(promptIdx, { answers: [], packId: undefined });
    setBulkDrafts((prev) => ({ ...prev, [p.id]: '' }));
    setShowAllAnswersByPrompt((prev) => ({ ...prev, [p.id]: false }));
    if (editingNoteTarget?.promptId === p.id) {
      setEditingNoteTarget(null);
    }
    setPublishError('');
    setAutoSaveLabel(`Cleared ${clearedCount} answers in Round ${promptIdx + 1}`);
    confirmedGuardRef.current = true;
    confirmDialogRef.current?.close();
    setConfirmAction(null);
  }

  function confirmClearAllRoundsAnswers() {
    const totalCleared = config.prompts.reduce((sum, item) => sum + item.answers.length, 0);
    markFirstEdit('answer_clear_all_rounds');
    setHasDirtyEdits(true);
    setDirtyPromptIds(Object.fromEntries(config.prompts.map((item) => [item.id, true])));
    const emptyBulk: Record<string, string> = {};
    for (const item of config.prompts) {
      emptyBulk[item.id] = '';
    }
    setConfig((prev) => ({
      ...prev,
      prompts: prev.prompts.map((item) => ({ ...item, answers: [], packId: undefined })),
    }));
    setBulkDrafts(emptyBulk);
    setShowAllAnswersByPrompt({});
    setEditingNoteTarget(null);
    setIncompleteRoundIndices([]);
    setPublishError('');
    setAutoSaveLabel(`Cleared all ${totalCleared} answers`);
    confirmedGuardRef.current = true;
    confirmDialogRef.current?.close();
    setConfirmAction(null);
  }

  const hasClearableDraft =
    activeTemplateId !== 'blank' ||
    Boolean(editingDiveId) ||
    Boolean(config.title.trim()) ||
    Boolean((config.subtitle || '').trim()) ||
    Boolean((config.creatorName || '').trim()) ||
    Boolean(
      config.gift?.enabled ||
        config.gift?.recipientName?.trim() ||
        config.gift?.senderName?.trim() ||
        config.gift?.introMessage?.trim() ||
        config.gift?.finaleMessage?.trim()
    ) ||
    config.prompts.length > 1 ||
    config.prompts.some((p) => Boolean(p.prompt.trim()) || p.answers.length > 0) ||
    Object.values(bulkDrafts).some((v) => Boolean(v.trim())) ||
    Object.values(newAnsText).some((v) => Boolean(v.trim())) ||
    Object.values(newAnsNote).some((v) => Boolean(v.trim()));

  function openClearAllDialog() {
    if (!hasClearableDraft) return;
    dismissUndoToast();
    confirmedGuardRef.current = false;
    setConfirmAction({ kind: 'clear_all' });
  }

  function confirmClearAllDeck() {
    const prevRounds = config.prompts.length;
    const prevAnswers = config.prompts.reduce((sum, item) => sum + item.answers.length, 0);
    confirmedGuardRef.current = true;
    confirmDialogRef.current?.close();
    setConfirmAction(null);
    markFirstEdit('clear_all');
    trackEvent('maker_clear_all', { rounds: prevRounds, answers: prevAnswers });
    triggerUndoToast(
      `Cleared all (${prevRounds} round${prevRounds === 1 ? '' : 's'}, ${prevAnswers} answer${prevAnswers === 1 ? '' : 's'})`
    );
    resetWorkspaceDraft('blank', createBlankDiveConfig(1), 'Cleared all');
    window.requestAnimationFrame(() => {
      titleInputRef.current?.focus({ preventScroll: true });
    });
  }

  function handleExportJson() {
    trackEvent('maker_json_export', { rounds: config.prompts.length });
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const slug = config.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 36) || 'custom-krillion';
    a.href = url;
    a.download = `${slug}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleImportFile(e: Event) {
    const inputEl = e.currentTarget as HTMLInputElement;
    const file = inputEl.files?.[0];
    inputEl.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = normalizeImportedDiveJson(JSON.parse(String(reader.result || '{}')));
        if (parsed) {
          markFirstEdit('import_json');
          setConfig(parsed);
          setBulkDrafts({});
          setExpandedPromptIdx(0);
          setEditingNoteTarget(null);
          setIncompleteRoundIndices([]);
          setPublishError('');
          setHasDirtyEdits(true);
          setDirtyPromptIds(Object.fromEntries(parsed.prompts.map((item) => [item.id, true])));
          setSamplePromptIds({});
          setAutoSaveLabel(`Imported ${file.name}`);
          trackEvent('maker_json_import', { ok: true, rounds: parsed.prompts.length });
        } else {
          setPublishError('JSON file did not contain valid prompts/questions.');
          trackEvent('maker_json_import', { ok: false, rounds: 0 });
        }
      } catch {
        setPublishError('Could not parse JSON file.');
        trackEvent('maker_json_import', { ok: false, rounds: 0 });
      }
    };
    reader.readAsText(file);
  }

  async function openMakerShareModal(nextUrl: string) {
    dismissUndoToast();
    const autoCopied = await copyTextSafe(nextUrl);
    if (autoCopied) {
      setCopiedKey('pub');
      setCopyStatus(formatVoiceOverSafeStatus('Link auto-copied — paste in your group chat!'));
      trackEvent('maker_share_copy', { kind: 'auto_pub', ok: true });
    } else {
      setCopiedKey(null);
      setCopyStatus('');
    }
    shareDialogRef.current?.showModal();
  }

  async function publishDiveConfig(targetConfig: DiveConfig, opts?: { trimmedEmpty?: number }) {
    if (publishInFlightRef.current) return;
    publishInFlightRef.current = true;
    const totalAnswers = targetConfig.prompts.reduce((sum, p) => sum + p.answers.length, 0);
    const hasNotes = targetConfig.prompts.some((p) => p.answers.some((a) => Boolean(a.note)));
    const isUpdate = Boolean(editingDiveId && editingToken);
    const msSinceFirstEdit =
      firstEditAtRef.current !== null
        ? Math.max(0, Math.round(performance.now() - firstEditAtRef.current))
        : 0;

    trackEvent('maker_publish_submit', {
      is_update: isUpdate,
      rounds: targetConfig.prompts.length,
      total_answers: totalAnswers,
      timer: targetConfig.timerSeconds,
      has_gift: Boolean(targetConfig.gift?.enabled),
      has_notes: hasNotes,
      match_mode: targetConfig.defaultMatchMode || 'smart',
      ...(opts?.trimmedEmpty ? { trimmed_empty: opts.trimmedEmpty } : {}),
    });

    setPublishing(true);
    const origin = window.location.origin;

    try {
      if (editingDiveId && editingToken) {
        const res = await fetch(`/api/dives/${encodeURIComponent(editingDiveId)}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-Edit-Token': editingToken,
          },
          body: JSON.stringify({ config: targetConfig }),
        });
        const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (data.ok) {
          const nextPublishedUrl = `${origin}/d/${editingDiveId}/`;
          setPublishStorage('d1');
          setPublishFallbackReason('');
          setPublishedUrl(nextPublishedUrl);
          setPrivateEditUrl(`${origin}/d/${editingDiveId}/#edit=${encodeURIComponent(editingToken)}`);
          trackEvent('maker_publish_success', {
            is_update: true,
            storage: 'd1',
            rounds: targetConfig.prompts.length,
            total_answers: totalAnswers,
            ms_since_first_edit: msSinceFirstEdit,
          });
          setHasDirtyEdits(false);
          setDirtyPromptIds({});
          setSamplePromptIds({});
          if (openLiveAfterPublishRef.current) {
            openLiveAfterPublishRef.current = false;
            window.location.href = `/p/?dive=${encodeURIComponent(editingDiveId)}&autolive=1`;
            return;
          }
          await openMakerShareModal(nextPublishedUrl);
          setPublishing(false);
          return;
        }
        if (res.status === 413 || res.status === 429) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
      }

      let parentDiveId: string | undefined;
      let shareChannel = 'maker';
      try {
        const rawLin = window.__LINEAGE__ || JSON.parse(sessionStorage.getItem('ck_last_lineage') || 'null');
        const ownedIds = getOwnedDives().map((d) => d.id);
        if (rawLin && shouldAttachLineageAsParent(rawLin.diveId, ownedIds)) {
          parentDiveId = rawLin.diveId;
          shareChannel = 'maker_after_play';
        }
      } catch {}

      const res = await fetch('/api/dives', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: targetConfig, parentDiveId, shareChannel }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        id?: string;
        editToken?: string;
        error?: string;
      };
      if (data.ok && data.id && data.editToken) {
        const record: OwnedDiveRecord = {
          id: data.id,
          title: targetConfig.title,
          editToken: data.editToken,
          createdAt: new Date().toISOString(),
        };
        saveOwnedDive(record);
        setOwnedDives(getOwnedDives());
        setEditingDiveId(data.id);
        setEditingToken(data.editToken);
        const nextPublishedUrl = `${origin}/d/${data.id}/`;
        setPublishStorage('d1');
        setPublishFallbackReason('');
        setPublishedUrl(nextPublishedUrl);
        setPrivateEditUrl(`${origin}/d/${data.id}/#edit=${encodeURIComponent(data.editToken)}`);
        trackEvent('maker_publish_success', {
          is_update: false,
          storage: 'd1',
          rounds: targetConfig.prompts.length,
          total_answers: totalAnswers,
          ms_since_first_edit: msSinceFirstEdit,
        });
        setHasDirtyEdits(false);
        setDirtyPromptIds({});
        setSamplePromptIds({});
        try {
          sessionStorage.removeItem('ck_last_lineage');
        } catch {}
        if (openLiveAfterPublishRef.current) {
          openLiveAfterPublishRef.current = false;
          window.location.href = `/p/?dive=${encodeURIComponent(data.id)}&autolive=1`;
          return;
        }
        await openMakerShareModal(nextPublishedUrl);
        setPublishing(false);
        return;
      }
      throw new Error(data.error || `HTTP ${res.status}`);
    } catch (err) {
      if (openLiveAfterPublishRef.current) {
        openLiveAfterPublishRef.current = false;
        try {
          window.sessionStorage.setItem('ck_pending_puffer_dive', JSON.stringify(targetConfig));
        } catch {}
        window.location.href = '/p/?dive=session&autolive=1';
        return;
      }
      const fallbackReason = (err instanceof Error ? err.message : 'Server unavailable').slice(0, 100);
      const encoded = encodeDiveFallbackPayload(targetConfig);
      const nextPublishedUrl = `${origin}/d/#payload=${encoded}`;
      setPublishStorage('fallback_hash');
      setPublishFallbackReason(fallbackReason);
      setPublishedUrl(nextPublishedUrl);
      setPrivateEditUrl('');
      trackEvent('maker_publish_success', {
        is_update: isUpdate,
        storage: 'fallback_hash',
        rounds: targetConfig.prompts.length,
        total_answers: totalAnswers,
        ms_since_first_edit: msSinceFirstEdit,
        fallback_reason: fallbackReason.slice(0, 80),
      });
      await openMakerShareModal(nextPublishedUrl);
    } finally {
      publishInFlightRef.current = false;
      setPublishing(false);
    }
  }

  async function handlePublish(e: Event) {
    e.preventDefault();
    if (publishInFlightRef.current || publishing) return;
    setPublishError('');
    setIncompleteRoundIndices([]);

    const workingConfig = commitPendingQuickAnswers(config);
    const audit = partitionPromptsForPublish(workingConfig.prompts);
    if (audit.invalidIndices.length > 0 && audit.validPrompts.length > 0 && audit.partialInvalidIndices.length === 0) {
      await handleTrimEmptyAndPublish();
      return;
    }
    if (audit.invalidIndices.length > 0) {
      const firstIdx = audit.invalidIndices[0];
      const firstPrompt = workingConfig.prompts[firstIdx];
      const invLabels = audit.invalidIndices.map((idx) => `Round ${idx + 1}`).join(', ');
      const msg =
        audit.invalidIndices.length === 1
          ? `Round ${firstIdx + 1} needs ${describeIncompletePrompt(firstPrompt)}.`
          : `${audit.invalidIndices.length} incomplete rounds (${invLabels}) need a prompt question and at least 1 answer${
              audit.validPrompts.length > 0
                ? ` — ${audit.validPrompts.length} other round${audit.validPrompts.length === 1 ? ' is' : 's are'} ready to publish.`
                : '.'
            }`;

      setIncompleteRoundIndices(audit.invalidIndices);
      setPublishError(msg);
      openLiveAfterPublishRef.current = false;
      trackEvent('maker_publish_error', {
        reason: 'empty_round',
        invalid_count: audit.invalidIndices.length,
        valid_count: audit.validPrompts.length,
        all_blank_invalid: audit.partialInvalidIndices.length === 0,
      });

      if (audit.validPrompts.length === 0) {
        focusPromptRound(firstIdx, firstPrompt.prompt.trim() ? 'answer' : 'prompt', workingConfig.prompts);
      } else {
        setExpandedPromptIdx(firstIdx);
        setEditingNoteTarget(null);
        window.requestAnimationFrame(() => {
          errorBannerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
      }
      return;
    }

    let readyConfig = workingConfig;
    if (!readyConfig.title.trim()) {
      const autoTitle = deriveAutoDiveTitle(readyConfig.prompts);
      readyConfig = { ...readyConfig, title: autoTitle };
      setConfig(readyConfig);
      setAutoSaveLabel('Auto-titled from Round 1');
      trackEvent('maker_title_autofill', { len: autoTitle.length, from_trim: false });
    }

    await publishDiveConfig(readyConfig);
  }

  async function handleTrimEmptyAndPublish() {
    if (publishInFlightRef.current || publishing) return;
    setPublishError('');
    setIncompleteRoundIndices([]);
    const workingConfig = commitPendingQuickAnswers(config);

    const audit = partitionPromptsForPublish(workingConfig.prompts);
    if (audit.validPrompts.length === 0) {
      const firstPrompt = workingConfig.prompts[0];
      setIncompleteRoundIndices(audit.invalidIndices);
      setPublishError(`Round 1 needs ${describeIncompletePrompt(firstPrompt)}.`);
      focusPromptRound(0, firstPrompt.prompt.trim() ? 'answer' : 'prompt', workingConfig.prompts);
      return;
    }

    const removedCount = audit.invalidIndices.length;
    const autoTitled = !workingConfig.title.trim();
    const resolvedTitle = autoTitled ? deriveAutoDiveTitle(audit.validPrompts) : workingConfig.title;
    if (autoTitled) {
      trackEvent('maker_title_autofill', { len: resolvedTitle.length, from_trim: true });
    }
    const trimmedConfig: DiveConfig = {
      ...workingConfig,
      title: resolvedTitle,
      prompts: audit.validPrompts,
    };
    setConfig(trimmedConfig);
    setExpandedPromptIdx(0);
    setEditingNoteTarget(null);
    setHasDirtyEdits(true);
    setDirtyPromptIds(Object.fromEntries(trimmedConfig.prompts.map((item) => [item.id, true])));
    if (autoTitled && removedCount > 0) {
      setAutoSaveLabel(`Auto-titled · removed ${removedCount} empty round${removedCount === 1 ? '' : 's'}`);
    } else if (autoTitled) {
      setAutoSaveLabel('Auto-titled from Round 1');
    } else if (removedCount > 0) {
      setAutoSaveLabel(`Removed ${removedCount} incomplete round${removedCount === 1 ? '' : 's'}`);
    }
    await publishDiveConfig(trimmedConfig, removedCount > 0 ? { trimmedEmpty: removedCount } : undefined);
  }

  async function copyField(key: string, text: string) {
    const ok = await copyTextSafe(text);
    trackEvent('maker_share_copy', { kind: key, ok });
    setCopiedKey(ok ? key : null);
    setCopyStatus(formatVoiceOverSafeStatus(ok ? 'Copied link!' : 'Copy failed'));
    window.setTimeout(() => {
      setCopiedKey(null);
      setCopyStatus('');
    }, 2000);
  }

  async function shareMakerNative() {
    if (!publishedUrl) return;
    if (canNativeShare && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: config.title || 'Custom Krillion Dive',
          url: publishedUrl,
        });
        trackEvent('maker_share_copy', { kind: 'native_share', ok: true });
        setCopiedKey('pub');
        setCopyStatus(formatVoiceOverSafeStatus('Shared to chat ✓'));
        return;
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
      }
    }
    await copyField('pub', publishedUrl);
  }

  const untouchedSampleIndices = !editingDiveId
    ? config.prompts
        .map((pr, i) => (samplePromptIds[pr.id] && pr.answers.length > 0 ? i : -1))
        .filter((i) => i >= 0)
    : [];
  const hasCustomRoundsAlongsideSamples =
    untouchedSampleIndices.length > 0 && untouchedSampleIndices.length < config.prompts.length;
  const activeTemplateMeta = SCENARIO_TEMPLATES.find((t) => t.id === activeTemplateId) || null;

  function removeUntouchedSampleRounds() {
    if (!hasCustomRoundsAlongsideSamples) return;
    const removeSet = new Set(untouchedSampleIndices);
    const removedCount = untouchedSampleIndices.length;
    triggerUndoToast(`Removed ${removedCount} untouched sample round${removedCount === 1 ? '' : 's'}`);
    markFirstEdit('sample_cleanup');
    markDirty();
    setIncompleteRoundIndices([]);
    setPublishError('');
    const nextPrompts = config.prompts.filter((_, i) => !removeSet.has(i));
    if (nextPrompts.length === 0) return;
    setConfig((prev) => ({
      ...prev,
      prompts: prev.prompts.filter((_, i) => !removeSet.has(i)),
    }));
    setSamplePromptIds({});
    setEditingNoteTarget(null);
    setExpandedPromptIdx((cur) => {
      if (cur === null) return 0;
      if (removeSet.has(cur) || cur >= nextPrompts.length) return 0;
      return cur;
    });
    setAutoSaveLabel(`Removed ${removedCount} sample round${removedCount === 1 ? '' : 's'}`);
  }

  return (
    <div class="ck-maker">
      {/* 1. Compact Blank-First Header + Collapsible Template Drawer */}
      <div class="ck-scenario-bar">
        <div class="ck-scenario-bar-head">
          <div class="ck-scenario-status-left">
            <span class="ck-section-kicker">
              {activeTemplateMeta
                ? `TEMPLATE: ${activeTemplateMeta.title.toUpperCase()}`
                : 'BLANK DECK · TYPE YOUR ROUND 1 BELOW'}
            </span>
            {activeTemplateId !== 'blank' && (
              <button type="button" class="ck-text-btn" onClick={handleStartBlank}>
                ↺ Start Blank
              </button>
            )}
          </div>
          <div class="ck-autosave-wrap">
            {lastUndoBackup && (
              <button
                type="button"
                class="ck-text-btn ck-undo-fallback-btn"
                onClick={() => performUndo(lastUndoBackup)}
              >
                ↶ Undo last change
              </button>
            )}
            <span class="ck-autosave-pill" role="status">
              <Icon name="check" size={14} /> {autoSaveLabel}
            </span>
          </div>
        </div>
        <details ref={templateDrawerRef} class="ck-template-drawer">
          <summary class="ck-template-drawer-summary">
            Or start from a template (Birthday Gift, Classroom, Club PR, Friends 1v1) ▾
          </summary>
          <div class="ck-template-drawer-body">
            <p class="ck-template-drawer-note">
              Templates pre-fill sample rounds &amp; recommended timers. You can edit, clear, or undo anytime.
            </p>
            <div class="ck-scenario-grid">
              {SCENARIO_TEMPLATES.slice(0, 4).map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  class={`ck-scenario-card ${activeTemplateId === tpl.id ? 'is-active' : ''}`}
                  style={{ '--sc-accent': tpl.accent }}
                  onClick={() => applyScenarioTemplate(tpl.id)}
                >
                  <span class="ck-scenario-badge" style={{ color: tpl.accent }}>
                    <Icon name={SCENARIO_ICON[tpl.id] || 'sparkles'} size={14} />
                    {tpl.badge}
                  </span>
                  <strong class="ck-scenario-title">{tpl.title}</strong>
                  <span class="ck-scenario-sub">{tpl.subtitle}</span>
                </button>
              ))}
            </div>
            {onSwitchToReel && (
              <div class="ck-reel-callout">
                <span>
                  <Icon name="film" size={16} /> Filming a 9:16 TikTok or Campus Club Promo Reel?
                </span>
                <button type="button" class="ck-text-btn" onClick={onSwitchToReel}>
                  OPEN 9:16 REEL STUDIO →
                </button>
              </div>
            )}
          </div>
        </details>
      </div>

      {/* Previously Published Dives Quick Re-Open */}
      {ownedDives.length > 0 && (
        <div class="ck-owned-strip">
          <span class="ck-owned-label">
            <Icon name="key" size={14} /> RECENT SHORT LINKS:
          </span>
          <div class="ck-owned-chips">
            {ownedDives.slice(0, 10).map((d) => (
              <div key={d.id} class="ck-owned-item">
                <button
                  type="button"
                  class={`ck-owned-chip ${editingDiveId === d.id ? 'active' : ''}`}
                  onClick={() => {
                    loadRemoteDiveForEdit(d.id, d.editToken);
                  }}
                >
                  /d/{d.id}/ · {d.title.slice(0, 20)}
                </button>
                <a
                  href={`/p/?dive=${encodeURIComponent(d.id)}&autolive=1`}
                  class="ck-owned-live-pill"
                  data-track-click="maker_owned_host_live"
                >
                  🐡 Host Live
                </a>
                <button
                  type="button"
                  class="ck-owned-csv-btn"
                  disabled={exportingCsvId === d.id}
                  onClick={() => {
                    void handleExportOwnedCsv(d.id, d.editToken);
                  }}
                  title={`Export all saved scores for /d/${d.id}/ as CSV`}
                >
                  {exportingCsvId === d.id ? 'CSV…' : '⬇ CSV'}
                </button>
              </div>
            ))}
          </div>
          {ownedCsvStatus && (
            <span class="ck-copy-tip-inline" role="status">
              {ownedCsvStatus}
            </span>
          )}
        </div>
      )}

      {/* 2. Main Maker Form */}
      <form
        ref={formRef}
        class="ck-maker-form"
        onSubmit={handlePublish}
        noValidate
        aria-label="Custom Krillion Game Maker"
      >
        <div class="ck-pixel-panel">
          <div class="ck-field">
            <label for={`${uid}-title`} class="ck-field-label">
              DIVE TITLE <span class="ck-field-opt">(OPTIONAL · AUTO-NAMED IF BLANK)</span>
            </label>
            <input
              ref={titleInputRef}
              id={`${uid}-title`}
              name="title"
              type="text"
              maxLength={80}
              value={config.title}
              onInput={(e) => {
                markFirstEdit('title');
                markDirty();
                setIncompleteRoundIndices([]);
                setPublishError('');
                setConfig({ ...config, title: (e.currentTarget as HTMLInputElement).value });
              }}
              placeholder="e.g. Friday Night Squad Trivia, Model UN Rush..."
              class="ck-pixel-input"
            />
          </div>

          <details
            class="ck-remix-more ck-maker-settings-more"
            open={settingsOpen}
            onToggle={(e) => setSettingsOpen((e.currentTarget as HTMLDetailsElement).open)}
          >
            <summary class="ck-remix-more-summary">
              <span>
                SETTINGS · {config.timerSeconds === 0 ? 'UNTIMED' : `${config.timerSeconds}S`} ·{' '}
                {config.defaultMatchMode === 'strict' ? 'STRICT' : 'SMART'}
                {config.roundsPerGame
                  ? ` · ${config.roundsPerGame} ${config.shufflePrompts ? 'RANDOM' : 'MAX'}`
                  : config.shufflePrompts
                    ? ' · SHUFFLED'
                    : ''}
                {config.revealBestAfterRound === false ? ' · END REVEAL' : ''}
                {config.gift?.enabled ? ' · GIFT ON' : ''}
              </span>
              <span>{settingsOpen ? 'HIDE ▲' : 'CUSTOMIZE ▾'}</span>
            </summary>

            <div class="ck-remix-more-body">
              <div class="ck-field">
                <label for={`${uid}-creator`} class="ck-field-label">
                  HOST / CREATOR NAME (OPTIONAL)
                </label>
                <input
                  id={`${uid}-creator`}
                  name="creatorName"
                  type="text"
                  maxLength={32}
                  value={config.creatorName || ''}
                  onInput={(e) => {
                    markFirstEdit('creator');
                    markDirty();
                    setConfig({ ...config, creatorName: (e.currentTarget as HTMLInputElement).value });
                  }}
                  placeholder="e.g. Sam, Period 3 Bio, Campus MUN"
                  class="ck-pixel-input"
                />
              </div>

              <div class="ck-form-row-2">
                <fieldset class="ck-fieldset">
                  <legend class="ck-field-label">ROUND TIMER</legend>
                  <div class="ck-radio-pills">
                    {([15, 25, 40, 60, 0] as TimerSeconds[]).map((sec) => {
                      const rid = `${uid}-timer-${sec}`;
                      return (
                        <span key={sec} class="ck-radio-pill">
                          <input
                            type="radio"
                            id={rid}
                            name="timerSeconds"
                            value={String(sec)}
                            checked={config.timerSeconds === sec}
                            onChange={() => {
                              markFirstEdit('timer');
                              markDirty();
                              setConfig({ ...config, timerSeconds: sec });
                            }}
                          />
                          <label for={rid}>{sec === 0 ? 'UNTIMED' : `${sec}S`}</label>
                        </span>
                      );
                    })}
                  </div>
                </fieldset>

                <div class="ck-toggles-col">
                  <label class="ck-pref-row ck-pref-compact" for={`${uid}-smart`}>
                    <span class="ck-pref-copy">
                      <span class="ck-pref-label">4-Stage Smart Autocorrect</span>
                      <span class="ck-pref-desc">Forgives 1–2 letter typos like “bartisas → Barista”</span>
                    </span>
                    <span class="ck-rocker">
                      <input
                        type="checkbox"
                        id={`${uid}-smart`}
                        name="smartMatch"
                        checked={config.defaultMatchMode !== 'strict'}
                        onChange={(e) => {
                          markFirstEdit('smart_match');
                          markDirty();
                          const nextMode = (e.currentTarget as HTMLInputElement).checked ? 'smart' : 'strict';
                          setConfig({
                            ...config,
                            defaultMatchMode: nextMode,
                          });
                        }}
                      />
                      <span class="ck-rocker-track">
                        <span class="ck-rocker-thumb">{config.defaultMatchMode !== 'strict' ? 'ON' : 'OFF'}</span>
                      </span>
                    </span>
                  </label>

                  <label class="ck-pref-row ck-pref-compact" for={`${uid}-gift`}>
                    <span class="ck-pref-copy">
                      <span class="ck-pref-label">Gift Envelope &amp; Finale Card</span>
                      <span class="ck-pref-desc">Add an opening note and celebration card</span>
                    </span>
                    <span class="ck-rocker">
                      <input
                        type="checkbox"
                        id={`${uid}-gift`}
                        name="giftEnabled"
                        checked={Boolean(config.gift?.enabled)}
                        onChange={(e) => {
                          markFirstEdit('gift_enabled');
                          markDirty();
                          const checked = (e.currentTarget as HTMLInputElement).checked;
                          setConfig({
                            ...config,
                            gift: {
                              ...(config.gift || {
                                recipientName: '',
                                senderName: config.creatorName || '',
                                introMessage: 'Happy Birthday! Dive into our favorite memories:',
                                finaleMessage: 'You are One in a Krillion!',
                              }),
                              enabled: checked,
                            },
                          });
                        }}
                      />
                      <span class="ck-rocker-track">
                        <span class="ck-rocker-thumb">{config.gift?.enabled ? 'ON' : 'OFF'}</span>
                      </span>
                    </span>
                  </label>
                </div>
              </div>

              <div class="ck-form-row-2">
                <fieldset class="ck-fieldset">
                  <legend class="ck-field-label">ROUNDS PER DIVE</legend>
                  <div class="ck-radio-pills">
                    {([0, 5, 7, 10] as const).map((cap) => {
                      const rid = `${uid}-rpg-${cap}`;
                      const activeCap = config.roundsPerGame || 0;
                      return (
                        <span key={cap} class="ck-radio-pill">
                          <input
                            type="radio"
                            id={rid}
                            name="roundsPerGame"
                            value={String(cap)}
                            checked={activeCap === cap}
                            onChange={() => {
                              markFirstEdit('rounds_per_game');
                              markDirty();
                              setConfig({
                                ...config,
                                roundsPerGame: cap === 0 ? undefined : cap,
                                ...(cap > 0 && !config.shufflePrompts ? { shufflePrompts: true } : {}),
                              });
                            }}
                          />
                          <label for={rid}>{cap === 0 ? 'ALL' : String(cap)}</label>
                        </span>
                      );
                    })}
                  </div>
                  <p class="ck-pref-desc" style={{ marginTop: '6px' }}>
                    {config.roundsPerGame
                      ? config.prompts.length > config.roundsPerGame
                        ? `Draws ${config.roundsPerGame} ${config.shufflePrompts ? 'random ' : ''}prompts from your ${config.prompts.length}-prompt pool each dive.`
                        : `Active once you add more than ${config.roundsPerGame} prompts (currently ${config.prompts.length}).`
                      : `Plays all ${config.prompts.length} prompts in your pool. Pick 7 for classic random runs.`}
                  </p>
                </fieldset>

                <div class="ck-toggles-col">
                  <label class="ck-pref-row ck-pref-compact" for={`${uid}-shuffle`}>
                    <span class="ck-pref-copy">
                      <span class="ck-pref-label">Shuffle Prompt Order</span>
                      <span class="ck-pref-desc">Randomize which prompt comes first on every play &amp; replay</span>
                    </span>
                    <span class="ck-rocker">
                      <input
                        type="checkbox"
                        id={`${uid}-shuffle`}
                        name="shufflePrompts"
                        checked={Boolean(config.shufflePrompts)}
                        onChange={(e) => {
                          markFirstEdit('shuffle_prompts');
                          markDirty();
                          const checked = (e.currentTarget as HTMLInputElement).checked;
                          setConfig({
                            ...config,
                            shufflePrompts: checked || undefined,
                          });
                        }}
                      />
                      <span class="ck-rocker-track">
                        <span class="ck-rocker-thumb">{config.shufflePrompts ? 'ON' : 'OFF'}</span>
                      </span>
                    </span>
                  </label>

                  <label class="ck-pref-row ck-pref-compact" for={`${uid}-reveal-after`}>
                    <span class="ck-pref-copy">
                      <span class="ck-pref-label">Reveal Answers After Each Round</span>
                      <span class="ck-pref-desc">Turn off to show One in a Krillion &amp; tier lists only at the end</span>
                    </span>
                    <span class="ck-rocker">
                      <input
                        type="checkbox"
                        id={`${uid}-reveal-after`}
                        name="revealBestAfterRound"
                        checked={config.revealBestAfterRound !== false}
                        onChange={(e) => {
                          markFirstEdit('reveal_after_round');
                          markDirty();
                          const checked = (e.currentTarget as HTMLInputElement).checked;
                          setConfig({
                            ...config,
                            revealBestAfterRound: checked,
                          });
                        }}
                      />
                      <span class="ck-rocker-track">
                        <span class="ck-rocker-thumb">{config.revealBestAfterRound !== false ? 'ON' : 'OFF'}</span>
                      </span>
                    </span>
                  </label>
                </div>
              </div>

              {config.gift?.enabled && (
                <div class="ck-gift-editor-panel">
                  <div class="ck-form-row-2">
                    <div class="ck-field">
                      <label for={`${uid}-gift-to`} class="ck-field-label">
                        RECIPIENT NAME
                      </label>
                      <input
                        id={`${uid}-gift-to`}
                        name="giftRecipient"
                        type="text"
                        maxLength={40}
                        value={config.gift.recipientName || ''}
                        onInput={(e) => {
                          markFirstEdit('gift_recipient');
                          markDirty();
                          setConfig({
                            ...config,
                            gift: { ...config.gift!, recipientName: (e.currentTarget as HTMLInputElement).value },
                          });
                        }}
                        placeholder="e.g. Jordan"
                        class="ck-pixel-input"
                      />
                    </div>
                    <div class="ck-field">
                      <label for={`${uid}-gift-intro`} class="ck-field-label">
                        OPENING GIFT ENVELOPE MESSAGE
                      </label>
                      <input
                        id={`${uid}-gift-intro`}
                        name="giftIntro"
                        type="text"
                        maxLength={200}
                        value={config.gift.introMessage || ''}
                        onInput={(e) => {
                          markFirstEdit('gift_intro');
                          markDirty();
                          setConfig({
                            ...config,
                            gift: { ...config.gift!, introMessage: (e.currentTarget as HTMLInputElement).value },
                          });
                        }}
                        class="ck-pixel-input"
                      />
                    </div>
                  </div>
                  <div class="ck-field">
                    <label for={`${uid}-gift-finale`} class="ck-field-label">
                      FINALE CELEBRATION MESSAGE
                    </label>
                    <input
                      id={`${uid}-gift-finale`}
                      name="giftFinale"
                      type="text"
                      maxLength={200}
                      value={config.gift.finaleMessage || ''}
                      onInput={(e) => {
                        markFirstEdit('gift_finale');
                        markDirty();
                        setConfig({
                          ...config,
                          gift: { ...config.gift!, finaleMessage: (e.currentTarget as HTMLInputElement).value },
                        });
                      }}
                      class="ck-pixel-input"
                    />
                  </div>
                </div>
              )}
            </div>
          </details>
        </div>

        {/* 3. Mobile Horizontal Round Capsules + Progressive Prompt Cards */}
        <div class="ck-round-pills-mobile" role="navigation" aria-label="Round switcher">
          {config.prompts.map((rp, rIdx) => {
            const emptyWarn = incompleteRoundIndices.includes(rIdx) || (!rp.openJudge && rp.answers.length === 0);
            return (
              <button
                key={rp.id}
                type="button"
                class={`ck-round-pill-tab ${expandedPromptIdx === rIdx ? 'is-active' : ''}`}
                aria-expanded={expandedPromptIdx === rIdx}
                aria-controls={expandedPromptIdx === rIdx ? `${uid}-round-body-${rp.id}` : undefined}
                onClick={() => togglePromptExpanded(rIdx)}
              >
                <span>R{rIdx + 1}</span>
                {emptyWarn && <span class="ck-round-pill-dot" aria-hidden="true" />}
              </button>
            );
          })}
          {config.prompts.length < MAX_DIVE_PROMPTS && (
            <button type="button" class="ck-round-pill-add" onClick={addPromptCard}>
              + Round
            </button>
          )}
        </div>

        <div class="ck-prompts-stack">
          {config.prompts.map((p, idx) => {
            const isExpanded = expandedPromptIdx === idx;
            const isIncomplete = incompleteRoundIndices.includes(idx);
            const viewMode = editorTabByPrompt[p.id] || 'quick';
            const showAll = Boolean(showAllAnswersByPrompt[p.id]);
            const visibleAnswers = showAll ? p.answers : p.answers.slice(0, 14);
            const bulkValue =
              bulkDrafts[p.id] !== undefined ? bulkDrafts[p.id] : serializeAnswersToBulk(p.answers);

            if (!isExpanded) {
              return (
                <section
                  key={p.id}
                  id={`${uid}-round-${p.id}`}
                  class={`ck-prompt-card collapsed${isIncomplete ? ' is-incomplete' : ''}`}
                  data-round-state="collapsed"
                  aria-label={`Round ${idx + 1} (collapsed)`}
                >
                  <div class="ck-round-summary-row">
                    <button
                      type="button"
                      class="ck-round-summary-btn"
                      aria-expanded={false}
                      onClick={() => togglePromptExpanded(idx)}
                    >
                      <Icon name="chevronRight" size={14} class="ck-round-chevron" />
                      <span class="ck-round-badge">ROUND {idx + 1}</span>
                      <span class="ck-round-summary-title">{p.prompt || 'Untitled prompt'}</span>
                      <span class="ck-round-summary-meta">
                        {!editingDiveId && samplePromptIds[p.id] && p.answers.length > 0 && (
                          <span class="ck-pill ck-round-sample-pill" title="Untouched template sample round">
                            SAMPLE
                          </span>
                        )}
                        {isIncomplete && (
                          <span class="ck-pill ck-round-incomplete-pill">INCOMPLETE</span>
                        )}
                        <span class="ck-round-dots" aria-hidden="true">
                          {TIER_ORDER.map((tier) => (
                            <span
                              key={tier}
                              class="ck-px-dot"
                              style={{
                                background: p.answers.some((a) => a.tier === tier)
                                  ? TIER_META[tier].color
                                  : 'rgba(125,147,184,0.2)',
                              }}
                            />
                          ))}
                        </span>
                        <span class="ck-pill">{p.answers.length} answers</span>
                      </span>
                    </button>

                    <div class="ck-prompt-card-tools">
                      <button
                        type="button"
                        class="ck-round-edit-btn"
                        aria-label={`Expand Round ${idx + 1}`}
                        onClick={() => togglePromptExpanded(idx)}
                      >
                        EDIT
                      </button>
                      <button
                        type="button"
                        class="ck-icon-btn"
                        disabled={idx === 0}
                        aria-label={`Move Round ${idx + 1} up`}
                        onClick={() => movePromptCard(idx, -1)}
                      >
                        <Icon name="arrowUp" size={14} />
                      </button>
                      <button
                        type="button"
                        class="ck-icon-btn"
                        disabled={idx === config.prompts.length - 1}
                        aria-label={`Move Round ${idx + 1} down`}
                        onClick={() => movePromptCard(idx, 1)}
                      >
                        <Icon name="arrowDown" size={14} />
                      </button>
                      {config.prompts.length > 1 && (
                        <button
                          type="button"
                          class="ck-icon-btn ck-danger-icon"
                          aria-label={`Delete Round ${idx + 1}`}
                          onClick={() => removePromptCard(idx)}
                        >
                          <Icon name="close" size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                </section>
              );
            }

            const activeNoteEntry =
              editingNoteTarget && editingNoteTarget.promptId === p.id
                ? p.answers[editingNoteTarget.ansIdx]
                : null;

            return (
              <section
                key={p.id}
                id={`${uid}-round-${p.id}`}
                class={`ck-prompt-card is-expanded${isIncomplete ? ' is-incomplete' : ''}`}
                data-round-state="expanded"
                aria-label={`Round ${idx + 1} (editing)`}
              >
                <div class="ck-prompt-card-top">
                  <button
                    type="button"
                    class="ck-round-active-head"
                    aria-expanded={true}
                    aria-controls={`${uid}-round-body-${p.id}`}
                    aria-label={`Collapse Round ${idx + 1}`}
                    title={`Collapse Round ${idx + 1}`}
                    onClick={() => togglePromptExpanded(idx)}
                  >
                    <Icon name="chevronDown" size={15} class="ck-round-chevron is-open" />
                    <span class="ck-round-badge is-active">ROUND {idx + 1}</span>
                    <span class="ck-round-editing-tag">
                      <span class="ck-editing-pip" aria-hidden="true" />
                      EDITING
                    </span>
                    <span class="ck-round-count-meta">{p.answers.length} ANSWERS</span>
                    {!editingDiveId && samplePromptIds[p.id] && p.answers.length > 0 && (
                      <span class="ck-pill ck-round-sample-pill" title="Untouched template sample round">
                        SAMPLE
                      </span>
                    )}
                  </button>
                  <div class="ck-prompt-card-tools">
                    <label for={`${uid}-pack-${p.id}`} class="visually-hidden">
                      Pre-fill Round {idx + 1} from 15 graded word packs
                    </label>
                    <select
                      key={`${p.id}-${p.packId || 'none'}-${selectResetSeq}`}
                      id={`${uid}-pack-${p.id}`}
                      name={`pack-${idx}`}
                      value={p.packId || ''}
                      onChange={(e) => loadPackIntoPrompt(idx, (e.currentTarget as HTMLSelectElement).value)}
                      class="ck-pack-select"
                    >
                      <option value="">Pre-fill from 15 graded word packs…</option>
                      {WORD_PACKS.map((wp) => (
                        <option key={wp.id} value={wp.id}>
                          {wp.category}: {wp.title} ({wp.answers.length} words)
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      class="ck-round-edit-btn ck-round-collapse-btn"
                      aria-expanded={true}
                      aria-controls={`${uid}-round-body-${p.id}`}
                      aria-label={`Collapse Round ${idx + 1}`}
                      onClick={() => togglePromptExpanded(idx)}
                    >
                      HIDE
                    </button>

                    <button
                      type="button"
                      class="ck-icon-btn"
                      disabled={idx === 0}
                      aria-label={`Move Round ${idx + 1} up`}
                      onClick={() => movePromptCard(idx, -1)}
                    >
                      <Icon name="arrowUp" size={14} />
                    </button>
                    <button
                      type="button"
                      class="ck-icon-btn"
                      disabled={idx === config.prompts.length - 1}
                      aria-label={`Move Round ${idx + 1} down`}
                      onClick={() => movePromptCard(idx, 1)}
                    >
                      <Icon name="arrowDown" size={14} />
                    </button>
                    {config.prompts.length > 1 && (
                      <button
                        type="button"
                        class="ck-icon-btn ck-danger-icon"
                        aria-label={`Delete Round ${idx + 1}`}
                        onClick={() => removePromptCard(idx)}
                      >
                        <Icon name="close" size={14} />
                      </button>
                    )}
                  </div>
                </div>

                <div id={`${uid}-round-body-${p.id}`} class="ck-prompt-card-body">
                  <div class="ck-field">
                    <label for={`${uid}-q-${p.id}`} class="ck-field-label">
                      PROMPT QUESTION
                    </label>
                    <input
                      id={`${uid}-q-${p.id}`}
                      name={`prompt-${idx}`}
                      type="text"
                      required
                      maxLength={140}
                      value={p.prompt}
                      onInput={(e) => {
                        markFirstEdit('prompt_text');
                        markDirty(p.id);
                        updatePrompt(idx, { prompt: (e.currentTarget as HTMLInputElement).value });
                      }}
                      placeholder="e.g. Name our favorite late-night food spot..."
                      class="ck-pixel-input"
                    />
                  </div>

                  <div class="ck-mode-bar">
                    <div class="ck-mini-tabs" role="group" aria-label="Answer editing view">
                      <button
                        type="button"
                        class={`ck-mini-tab ${viewMode === 'quick' ? 'active' : ''}`}
                        onClick={() => {
                          setBulkDrafts({ ...bulkDrafts, [p.id]: serializeAnswersToBulk(p.answers) });
                          setEditorTabByPrompt({ ...editorTabByPrompt, [p.id]: 'quick' });
                        }}
                      >
                        QUICK WORD POOL
                      </button>
                      <button
                        type="button"
                        class={`ck-mini-tab ${viewMode === 'pro' ? 'active' : ''}`}
                        onClick={() => {
                          setEditorTabByPrompt({ ...editorTabByPrompt, [p.id]: 'pro' });
                        }}
                      >
                        PRO 6-TIER + NOTES
                      </button>
                    </div>
                    <div class="ck-mode-bar-actions">
                      <button
                        type="button"
                        class="btn-quiet ck-btn-compact ck-ai-prompt-btn"
                        title="Copy a pipe-formatted prompt for Gemini, ChatGPT, or Claude"
                        onClick={() => void copyAiPromptForRound(idx)}
                      >
                        {aiPromptCopiedId === p.id ? 'PROMPT COPIED ✓' : '✨ COPY AI PROMPT'}
                      </button>
                      <button
                        type="button"
                        class="ck-clear-ans-btn"
                        disabled={p.answers.length === 0}
                        aria-label={`Clear all ${p.answers.length} answers in Round ${idx + 1}`}
                        onClick={() => openClearAnswersDialog(idx)}
                      >
                        CLEAR ALL ({p.answers.length})
                      </button>
                    </div>
                  </div>

                  <label class="ck-open-judge-toggle" for={`${uid}-openj-${p.id}`}>
                    <input
                      type="checkbox"
                      id={`${uid}-openj-${p.id}`}
                      checked={Boolean(p.openJudge)}
                      onChange={(e) => {
                        markFirstEdit('open_judge');
                        markDirty(p.id);
                        updatePrompt(idx, { openJudge: (e.currentTarget as HTMLInputElement).checked });
                      }}
                    />
                    <span>Open Mode — accept any answer (no answer list needed)</span>
                  </label>

                  {viewMode === 'pro' && (
                    <p class="ck-tap-tip">Tap any rarity badge to cycle Plankton → 1 in a Krillion</p>
                  )}

                  {viewMode === 'pro' ? (
                    <div class="ck-chips-editor">
                      <div class="ck-add-ans-bar">
                        <label for={`${uid}-newa-${p.id}`} class="visually-hidden">
                          New answer word
                        </label>
                        <input
                          id={`${uid}-newa-${p.id}`}
                          name={`newAns-${idx}`}
                          type="text"
                          maxLength={60}
                          value={newAnsText[p.id] || ''}
                          onInput={(e) =>
                            setNewAnsText({ ...newAnsText, [p.id]: (e.currentTarget as HTMLInputElement).value })
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.isComposing) {
                              e.preventDefault();
                              addSingleAnswer(idx);
                            }
                          }}
                          placeholder="Add answer (e.g. Kyoto Ramen)..."
                          class="ck-pixel-input"
                        />
                        <label for={`${uid}-newt-${p.id}`} class="visually-hidden">
                          Rarity tier for new answer
                        </label>
                        <select
                          id={`${uid}-newt-${p.id}`}
                          name={`newTier-${idx}`}
                          value={newAnsTier[p.id] || 'rare'}
                          onChange={(e) =>
                            setNewAnsTier({
                              ...newAnsTier,
                              [p.id]: (e.currentTarget as HTMLSelectElement).value as RarityTier,
                            })
                          }
                          class="ck-pack-select"
                        >
                          {TIER_ORDER.map((t) => (
                            <option key={t} value={t}>
                              {TIER_META[t].shortLabel} (+{TIER_META[t].points})
                            </option>
                          ))}
                        </select>
                        <label for={`${uid}-newn-${p.id}`} class="visually-hidden">
                          Optional secret Answer Note (up to 60 characters)
                        </label>
                        <input
                          id={`${uid}-newn-${p.id}`}
                          name={`newNote-${idx}`}
                          type="text"
                          maxLength={60}
                          value={newAnsNote[p.id] || ''}
                          onInput={(e) =>
                            setNewAnsNote({ ...newAnsNote, [p.id]: (e.currentTarget as HTMLInputElement).value })
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.isComposing) {
                              e.preventDefault();
                              addSingleAnswer(idx);
                            }
                          }}
                          placeholder="Optional note (≤60 chars)"
                          class="ck-pixel-input"
                        />
                        <button type="button" class="btn-quiet ck-btn-compact" onClick={() => addSingleAnswer(idx)}>
                          + ADD
                        </button>
                      </div>

                      {p.answers.length === 0 ? (
                        <div class="ck-empty-answers-box" role="status">
                          <strong>0 answers in Round {idx + 1}.</strong> Type a custom word above, switch to{' '}
                          <strong>BULK PASTE LINES</strong>, or pick a starter pack from the menu.
                        </div>
                      ) : (
                        <div class="ck-ans-pill-grid">
                          {visibleAnswers.map((ans, aIdx) => {
                            const isEditingNote =
                              editingNoteTarget?.promptId === p.id && editingNoteTarget.ansIdx === aIdx;
                            return (
                              <div
                                key={`${ans.text}-${aIdx}`}
                                class="ck-ans-pill"
                                style={{ borderColor: TIER_META[ans.tier].border }}
                              >
                                <button
                                  type="button"
                                  class="ck-tier-cycle-btn"
                                  style={{ color: TIER_META[ans.tier].color }}
                                  title={`${TIER_META[ans.tier].shortLabel} (+${TIER_META[ans.tier].points}) — click to cycle tier`}
                                  onClick={() => cycleAnswerTier(idx, aIdx)}
                                >
                                  <TierSprite tier={ans.tier} size={15} />
                                  <span>{TIER_META[ans.tier].shortLabel}</span>
                                </button>
                                <span class="ck-ans-word">{ans.text}</span>
                                <button
                                  type="button"
                                  class={`ck-note-pill-btn ${ans.note ? 'has-note' : ''}`}
                                  title={ans.note ? `Edit reveal note: ${ans.note}` : 'Add reveal note'}
                                  aria-expanded={isEditingNote}
                                  onClick={() =>
                                    setEditingNoteTarget(isEditingNote ? null : { promptId: p.id, ansIdx: aIdx })
                                  }
                                >
                                  {ans.note ? 'NOTE' : '+ NOTE'}
                                </button>
                                <button
                                  type="button"
                                  class="ck-ans-del"
                                  aria-label={`Remove ${ans.text}`}
                                  onClick={() => removeAnswer(idx, aIdx)}
                                >
                                  <Icon name="close" size={12} />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {activeNoteEntry && editingNoteTarget && (
                        <div class="ck-ans-note-drawer">
                          <label
                            for={`${uid}-note-${p.id}-${editingNoteTarget.ansIdx}`}
                            class="ck-field-label"
                          >
                            REVEAL NOTE FOR “{activeNoteEntry.text}” (≤60 CHARS)
                          </label>
                          <input
                            id={`${uid}-note-${p.id}-${editingNoteTarget.ansIdx}`}
                            name={`note-${idx}-${editingNoteTarget.ansIdx}`}
                            type="text"
                            maxLength={60}
                            value={activeNoteEntry.note || ''}
                            onInput={(e) =>
                              updateAnswerNote(
                                idx,
                                editingNoteTarget.ansIdx,
                                (e.currentTarget as HTMLInputElement).value
                              )
                            }
                            placeholder="Inside joke, date spot, or trivia fact..."
                            class="ck-pixel-input"
                          />
                          <button
                            type="button"
                            class="btn-quiet ck-btn-compact"
                            onClick={() => {
                              setEditingNoteTarget(null);
                            }}
                          >
                            DONE
                          </button>
                        </div>
                      )}

                      {p.answers.length > 14 && (
                        <div class="ck-more-answers-row">
                          <button
                            type="button"
                            class="ck-text-btn"
                            onClick={() =>
                              setShowAllAnswersByPrompt((prev) => ({ ...prev, [p.id]: !showAll }))
                            }
                          >
                            {showAll ? 'COLLAPSE LIST' : `SHOW ALL ${p.answers.length} ANSWERS`}
                          </button>
                          <span class="ck-more-answers-hint">
                            Switch to <strong>QUICK WORD POOL</strong> for fast bullet pasting.
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div class="ck-bulk-editor">
                      {p.openJudge && p.answers.length === 0 && (
                        <div class="ck-open-judge-note" role="status">
                          Open Mode active — friends can enter any creative response and score on speed &amp; originality.
                        </div>
                      )}
                      <label for={`${uid}-bulk-${p.id}`} class="ck-field-label">
                        PASTE WORDS OR BULLETS — AUTO-GRADED ACROSS ALL 6 TIERS (OR TYPE <code>Word | tier</code>)
                      </label>
                      <textarea
                        id={`${uid}-bulk-${p.id}`}
                        name={`bulk-${idx}`}
                        rows={6}
                        value={bulkValue}
                        placeholder={'Paste one answer per line (bullets trimmed automatically):\nBarista | plankton\nLate night taco truck | too_clever\nAirport lounge | rare\nSecret handshake | krillion | only OG squad gets this'}
                        onInput={(e) => {
                          const raw = (e.currentTarget as HTMLTextAreaElement).value;
                          markFirstEdit('bulk_paste');
                          markDirty(p.id);
                          setBulkDrafts({ ...bulkDrafts, [p.id]: raw });
                          const parsed = raw.trim() ? parseBulkAnswers(raw) : [];
                          updatePrompt(idx, { answers: parsed });
                        }}
                        class="ck-bulk-textarea"
                      />
                      {p.answers.length > 0 && (
                        <div class="ck-quick-chips" aria-label="Auto-graded preview chips">
                          {visibleAnswers.map((ans, aIdx) => (
                            <span
                              key={`${ans.text}-${aIdx}`}
                              class="ck-quick-chip"
                              style={{ borderColor: TIER_META[ans.tier].border }}
                            >
                              <span
                                class="ck-quick-chip-dot"
                                style={{ background: TIER_META[ans.tier].color }}
                                aria-hidden="true"
                              />
                              <span class="ck-quick-chip-text">{ans.text}</span>
                              <button
                                type="button"
                                class={`ck-quick-star ${ans.tier === 'krillion' ? 'is-krillion' : ''}`}
                                title={
                                  ans.tier === 'krillion'
                                    ? 'Demote from 1 in a Krillion (+120)'
                                    : 'Promote to 1 in a Krillion (+120)'
                                }
                                aria-label={
                                  ans.tier === 'krillion'
                                    ? `Unstar ${ans.text}`
                                    : `Promote ${ans.text} to 1 in a Krillion`
                                }
                                aria-pressed={ans.tier === 'krillion'}
                                onClick={() => promoteAnswerToKrillion(idx, aIdx)}
                              >
                                ⭐
                              </button>
                            </span>
                          ))}
                          {p.answers.length > 14 && (
                            <button
                              type="button"
                              class="ck-text-btn"
                              onClick={() =>
                                setShowAllAnswersByPrompt((prev) => ({ ...prev, [p.id]: !showAll }))
                              }
                            >
                              {showAll ? 'Show less' : `+${p.answers.length - 14} more`}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </section>
            );
          })}
        </div>

        {/* Untouched Sample Round Cleanup Warning + Add Round + Action Bar */}
        {hasCustomRoundsAlongsideSamples && (
          <div class="ck-sample-cleanup-banner" role="status">
            <span>
              Round {untouchedSampleIndices.map((i) => i + 1).join(', ')} still{' '}
              {untouchedSampleIndices.length === 1 ? 'has an' : 'have'} untouched template sample prompt.
            </span>
            <button
              type="button"
              class="btn-quiet ck-btn-compact"
              onClick={removeUntouchedSampleRounds}
            >
              REMOVE UNTOUCHED SAMPLES
            </button>
          </div>
        )}
        <div ref={bottomBarRef} class="ck-maker-bottom-bar">
          <div class="ck-maker-left-btns">
            <button type="button" class="btn-quiet" onClick={addPromptCard}>
              + ADD BLANK ROUND ({config.prompts.length}/{MAX_DIVE_PROMPTS})
            </button>
            {config.prompts.length < MAX_DIVE_PROMPTS && (
              <select
                key={`add-pack-${selectResetSeq}`}
                aria-label="Add a pre-filled round from 15 graded word packs"
                value=""
                class="ck-pack-select ck-add-pack-select"
                onChange={(e) => addPackPromptCard((e.currentTarget as HTMLSelectElement).value)}
              >
                <option value="">+ Add from word pack…</option>
                {WORD_PACKS.map((wp) => (
                  <option key={wp.id} value={wp.id}>
                    {wp.category}: {wp.title} ({wp.answers.length})
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              class="btn-quiet"
              onClick={() => {
                if (!previewOpen) {
                  const workingConfig = commitPendingQuickAnswers(config);
                  const audit = partitionPromptsForPublish(workingConfig.prompts);
                  if (audit.invalidIndices.length > 0) {
                    const firstIdx = audit.invalidIndices[0];
                    const firstPrompt = workingConfig.prompts[firstIdx];
                    setIncompleteRoundIndices(audit.invalidIndices);
                    setPublishError(
                      `Round ${firstIdx + 1} needs ${describeIncompletePrompt(firstPrompt)} before testing.`
                    );
                    focusPromptRound(
                      firstIdx,
                      firstPrompt.prompt.trim() ? 'answer' : 'prompt',
                      workingConfig.prompts
                    );
                    return;
                  }
                }
                setIncompleteRoundIndices([]);
                setPublishError('');
                setPreviewOpen((v) => !v);
              }}
            >
              {previewOpen ? 'HIDE TEST DRAFT' : 'TEST PLAY DRAFT'}
            </button>
            <button type="button" class="btn-quiet" onClick={handleExportJson}>
              EXPORT .JSON
            </button>
            <button type="button" class="btn-quiet" onClick={() => fileInputRef.current?.click()}>
              IMPORT .JSON
            </button>
            <button
              type="button"
              class="btn-quiet ck-clear-all-btn"
              disabled={!hasClearableDraft}
              onClick={openClearAllDialog}
            >
              CLEAR ALL
            </button>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            class="visually-hidden"
            id={`${uid}-import-json`}
            onChange={handleImportFile}
          />

          <button type="submit" class="btn-descend" data-smartlink-trigger disabled={publishing}>
            {publishing
              ? 'GENERATING LINK…'
              : editingDiveId
                ? `UPDATE /d/${editingDiveId}/`
                : 'PUBLISH & GET SHORT LINK'}
          </button>
          <button
            type="button"
            class="btn-cyan"
            disabled={publishing}
            onClick={(e) => {
              openLiveAfterPublishRef.current = true;
              void handlePublish(e);
            }}
          >
            🐡 PUBLISH &amp; HOST LIVE
          </button>
        </div>

        {/* Sticky single-row mobile publish bar */}
        <div
          class="ck-maker-sticky-bar"
          data-visible={stickyBarVisible ? '1' : '0'}
          aria-hidden={!stickyBarVisible}
        >
          <span class="ck-sticky-count">
            {config.prompts.length}R · {config.prompts.reduce((sum, item) => sum + item.answers.length, 0)}w
          </span>
          <button type="submit" class="btn-descend ck-btn-compact" disabled={publishing}>
            {publishing ? 'SAVING…' : editingDiveId ? `UPDATE /d/${editingDiveId}/` : 'PUBLISH LINK →'}
          </button>
          <button
            type="button"
            class="btn-cyan ck-btn-compact"
            disabled={publishing}
            onClick={(e) => {
              openLiveAfterPublishRef.current = true;
              void handlePublish(e);
            }}
          >
            🐡 LIVE
          </button>
        </div>

        {publishError && (() => {
          const errAudit = incompleteRoundIndices.length > 0 ? partitionPromptsForPublish(config.prompts) : null;
          const invalidCount = errAudit?.invalidIndices.length ?? 0;
          const validCount = errAudit?.validPrompts.length ?? 0;
          const firstInvalidIdx = errAudit && invalidCount > 0 ? errAudit.invalidIndices[0] : -1;
          const hasPartial = (errAudit?.partialInvalidIndices.length ?? 0) > 0;
          const dropLabel = hasPartial
            ? `REMOVE ${invalidCount} INCOMPLETE & PUBLISH (${validCount} READY)`
            : `DROP ${invalidCount} EMPTY ${invalidCount === 1 ? 'ROUND' : 'ROUNDS'} & PUBLISH (${validCount} READY)`;
          return (
            <div ref={errorBannerRef} class="ck-error-msg ck-error-banner" role="alert">
              <p class="ck-error-banner-text">{publishError}</p>
              {firstInvalidIdx !== -1 && (
                <div class="ck-error-actions">
                  {validCount > 0 ? (
                    <button
                      type="button"
                      class="btn-cyan ck-btn-compact"
                      disabled={publishing}
                      onClick={handleTrimEmptyAndPublish}
                    >
                      {dropLabel}
                    </button>
                  ) : (
                    <button
                      type="button"
                      class="btn-cyan ck-btn-compact"
                      disabled={publishing}
                      onClick={() => {
                        const starter = SCENARIO_TEMPLATES.find((t) => t.id !== 'blank') || SCENARIO_TEMPLATES[0];
                        if (starter) performApplyScenarioTemplate(starter.id);
                        setPublishError('');
                        setIncompleteRoundIndices([]);
                      }}
                    >
                      LOAD STARTER DECK →
                    </button>
                  )}
                  <button
                    type="button"
                    class="btn-quiet ck-btn-compact"
                    onClick={() => {
                      const targetPrompt = config.prompts[firstInvalidIdx];
                      focusPromptRound(
                        firstInvalidIdx,
                        targetPrompt?.prompt.trim() ? 'answer' : 'prompt'
                      );
                    }}
                  >
                    JUMP TO ROUND {firstInvalidIdx + 1}
                  </button>
                </div>
              )}
            </div>
          );
        })()}
      </form>

      {/* Optional Live Test Drawer */}
      {previewOpen && (
        <div class="ck-live-preview-box">
          <div class="ck-preview-head">
            <span>INSTANT DRAFT TEST BENCH</span>
            <button type="button" class="ck-text-btn" onClick={() => setPreviewOpen(false)}>
              CLOSE PREVIEW ×
            </button>
          </div>
          <DivePlayer initialDive={config} compact />
        </div>
      )}

      {/* Native Light-Dismiss Share Modal */}
      <dialog
        ref={shareDialogRef}
        closedby="any"
        aria-labelledby={`${uid}-share-title`}
        class="ck-site-dialog"
        onClose={() => {
          if (shareDialogRef.current) shareDialogRef.current.returnValue = '';
        }}
      >
        <div class="ck-site-dialog-panel">
          <header class="ck-site-dialog-header">
            <div>
              <p class="ck-site-dialog-eyebrow">
                {publishStorage === 'fallback_hash'
                  ? 'PORTABLE HASH LINK (OFFLINE FALLBACK)'
                  : 'SHORT LINK READY'}
              </p>
              <h2 id={`${uid}-share-title`}>
                {publishStorage === 'fallback_hash' ? 'Playable Link Ready' : 'Dive Is Live'}
              </h2>
            </div>
            <form method="dialog">
              <button type="submit" value="close" class="ck-site-dialog-close" aria-label="Close share dialog">
                ×
              </button>
            </form>
          </header>

          {publishStorage === 'fallback_hash' ? (
            <div class="ck-fallback-notice" role="status">
              <strong>Saved as an offline hash link — short code &amp; live leaderboard disabled.</strong>{' '}
              Cloud save could not store this deck{publishFallbackReason ? ` (${publishFallbackReason})` : ''}. Players
              can still play from this long URL, or you can trim a few answers and publish again for a short link.
            </div>
          ) : (
            <p class="ck-dialog-copy">
              Send this player link in iMessage, WhatsApp, Discord, or Instagram Bio — zero downloads required.
            </p>
          )}

          <span class="ck-copy-tip-inline" role="status">
            {copyStatus}
          </span>

          <div class="ck-share-primary-pair">
            <button
              type="button"
              class="btn-descend"
              data-copied={copiedKey === 'pub' ? '' : undefined}
              onClick={() => (canNativeShare ? void shareMakerNative() : void copyField('pub', publishedUrl))}
            >
              {copiedKey === 'pub' ? 'SHORTLINK COPIED ✓' : 'SHARE SHORTLINK'}
            </button>
            {onSwitchToReel ? (
              <button
                type="button"
                class="btn-cyan"
                data-track-click="maker_open_reel"
                onClick={() => {
                  shareDialogRef.current?.close();
                  onSwitchToReel();
                }}
              >
                🎬 1-TAP 9:16 REEL →
              </button>
            ) : (
              <a
                href={
                  publishStorage === 'd1' && editingDiveId
                    ? `/reel-studio/?code=${encodeURIComponent(editingDiveId)}`
                    : '/reel-studio/'
                }
                class="btn-cyan"
                data-track-click="maker_open_reel"
              >
                🎬 1-TAP 9:16 REEL →
              </a>
            )}
          </div>

          <details class="ck-remix-more">
            <summary class="ck-remix-more-summary">
              <span>MORE OPTIONS · PLAY LINK, LIVE ROOMS &amp; #EDIT RECOVERY</span>
              <span aria-hidden="true">▾</span>
            </summary>
            <div class="ck-remix-more-body">
              <div class="ck-share-field-box">
                <label for={`${uid}-pub-url`} class="ck-field-label">
                  {publishStorage === 'fallback_hash' ? 'PORTABLE PLAYER LINK (LONG URL)' : 'PUBLIC PLAYER LINK'}
                </label>
                <div class="ck-score-input-row">
                  <input id={`${uid}-pub-url`} type="text" readOnly value={publishedUrl} class="ck-pixel-input" />
                  <button
                    type="button"
                    class="btn-quiet ck-btn-compact"
                    data-copied={copiedKey === 'pub' ? '' : undefined}
                    onClick={() => copyField('pub', publishedUrl)}
                  >
                    {copiedKey === 'pub' ? 'COPIED ✓' : 'COPY URL'}
                  </button>
                </div>
              </div>

              {publishStorage === 'd1' && editingDiveId && (
                <div class="ck-share-field-box">
                  <label for={`${uid}-pub-code`} class="ck-field-label">
                    SHORT CODE (CUSTOMKRILLION.COM/C)
                  </label>
                  <div class="ck-score-input-row">
                    <input
                      id={`${uid}-pub-code`}
                      type="text"
                      readOnly
                      value={editingDiveId.toUpperCase()}
                      class="ck-pixel-input ck-code-readonly"
                    />
                    <button
                      type="button"
                      class="btn-quiet ck-btn-compact"
                      data-copied={copiedKey === 'code' ? '' : undefined}
                      onClick={() => copyField('code', editingDiveId.toUpperCase())}
                    >
                      {copiedKey === 'code' ? 'COPIED ✓' : 'COPY CODE'}
                    </button>
                  </div>
                </div>
              )}

              {privateEditUrl && (
                <div class="ck-share-field-box ck-secret-box">
                  <label for={`${uid}-edit-url`} class="ck-field-label">
                    SECRET CREATOR MANAGE LINK (#EDIT RECOVERY KEY)
                  </label>
                  <div class="ck-score-input-row">
                    <input id={`${uid}-edit-url`} type="text" readOnly value={privateEditUrl} class="ck-pixel-input" />
                    <button
                      type="button"
                      class="btn-quiet ck-btn-compact"
                      data-copied={copiedKey === 'edit' ? '' : undefined}
                      onClick={() => copyField('edit', privateEditUrl)}
                    >
                      {copiedKey === 'edit' ? 'SAVED ✓' : 'COPY EDIT'}
                    </button>
                  </div>
                </div>
              )}

              <div class="ck-dialog-actions-end">
                <a href={publishedUrl} class="btn-quiet ck-btn-compact" data-track-click="maker_open_live">
                  {publishStorage === 'fallback_hash' ? 'OPEN PLAYABLE LINK →' : 'PLAY & SET #1 TARGET →'}
                </a>
                {publishStorage === 'd1' && editingDiveId && (
                  <>
                    <a
                      href={`/p/?dive=${encodeURIComponent(editingDiveId)}&automatch=1`}
                      class="btn-quiet ck-btn-compact"
                      data-track-click="maker_open_puffer"
                    >
                      ⚡ AUTO-MATCH LIVE →
                    </a>
                    <a
                      href={`/p/?dive=${encodeURIComponent(editingDiveId)}&autolive=1`}
                      class="btn-quiet ck-btn-compact"
                      data-track-click="maker_open_puffer_private"
                    >
                      🔒 PRIVATE LIVE ROOM →
                    </a>
                  </>
                )}
              </div>
            </div>
          </details>

          <div class="ck-pro-probe-strip">
            <div class="ck-pro-probe-copy">
              <span class="ck-pro-probe-eyebrow">Host Pass ($9.99 one-time · optional)</span>
              <span>
                Cloud deck backup, 50 rounds / 500 answers, private room lock &amp; watermark-free 1080p MP4.
              </span>
              {hostProbeVoted && (
                <p class="ck-pro-probe-note" role="status">
                  Vote logged! All current tools stay 100% free.
                </p>
              )}
            </div>
            <button
              type="button"
              class="ck-pro-probe-cta"
              aria-pressed={hostProbeVoted}
              onClick={() => {
                if (hostProbeVoted) return;
                trackEvent('pro_probe_click', {
                  offer: 'host_pass_999',
                  placement: 'maker_publish',
                  dive_id: editingDiveId || '',
                });
                setHostProbeVoted(true);
              }}
            >
              {hostProbeVoted ? '✓ EARLY ACCESS VOTE LOGGED' : 'VOTE FOR HOST PASS ($9.99)'}
            </button>
          </div>

          <div class="ck-dialog-actions-end">
            <form method="dialog">
              <button type="submit" value="done" class="btn-quiet ck-btn-compact">
                KEEP EDITING
              </button>
            </form>
          </div>
        </div>
      </dialog>

      {/* Non-Blocking UNDO Notification Toast (popover="manual") */}
      <div role="region" aria-label="Notifications" class="ck-toast-region">
        <span class="visually-hidden" aria-live="polite">
          {toastLiveText}
        </span>
        <div
          ref={toastRef}
          popover="manual"
          class={`ck-undo-toast ${undoToast ? 'is-fallback-open' : ''}`}
          onMouseEnter={pauseUndoTimer}
          onMouseLeave={resumeUndoTimer}
          onFocusIn={pauseUndoTimer}
          onFocusOut={(e) => {
            if (!toastRef.current?.contains(e.relatedTarget as Node | null)) {
              resumeUndoTimer();
            }
          }}
        >
          {undoToast && (
            <>
              <span class="ck-undo-toast-msg">{undoToast.message}</span>
              <div class="ck-undo-toast-actions">
                <button
                  type="button"
                  class="btn-cyan ck-btn-compact"
                  onClick={() => performUndo(undoToast)}
                >
                  UNDO
                </button>
                <button
                  type="button"
                  class="ck-undo-toast-close"
                  aria-label="Dismiss notification"
                  onClick={dismissUndoToast}
                >
                  ×
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Confirmation Modal (Clear Round Answers & Clear All Draft — swaps use UNDO Toast) */}
      {(() => {
        const totalAnswersCount = config.prompts.reduce((sum, item) => sum + item.answers.length, 0);
        const promptForClear =
          confirmAction?.kind === 'clear_answers' &&
          confirmAction.promptIdx >= 0 &&
          confirmAction.promptIdx < config.prompts.length
            ? config.prompts[confirmAction.promptIdx]
            : null;

        return (
          <dialog
            ref={confirmDialogRef}
            closedby="any"
            aria-labelledby={`${uid}-confirm-title`}
            class="ck-site-dialog"
            onClose={() => {
              if (confirmDialogRef.current) confirmDialogRef.current.returnValue = '';
              if (confirmDialogRef.current?.open) return;
              confirmedGuardRef.current = true;
              setConfirmAction(null);
            }}
          >
            <div class="ck-site-dialog-panel">
              <header class="ck-site-dialog-header">
                <div>
                  <p class="ck-site-dialog-eyebrow">CONFIRM CLEAR</p>
                  <h2 id={`${uid}-confirm-title`}>
                    {confirmAction?.kind === 'clear_all'
                      ? 'Clear Entire Draft?'
                      : confirmAction?.kind === 'clear_answers'
                        ? `Clear Round ${confirmAction.promptIdx + 1} Answers?`
                        : 'Clear Answers?'}
                  </h2>
                </div>
                <button
                  type="button"
                  value="close"
                  class="ck-site-dialog-close"
                  aria-label="Cancel confirmation dialog"
                  onClick={cancelConfirmDialog}
                >
                  ×
                </button>
              </header>

              {confirmAction?.kind === 'clear_answers' && promptForClear && (
                <>
                  <p class="ck-dialog-copy">
                    Remove all <strong>{promptForClear.answers.length}</strong> answers from “
                    {promptForClear.prompt || 'Untitled prompt'}”? You can type your own answers from scratch or
                    re-load a starter pack anytime.
                  </p>

                  <div class="ck-dialog-actions-end">
                    <button
                      type="button"
                      value="cancel"
                      class="btn-quiet ck-btn-compact"
                      onClick={cancelConfirmDialog}
                    >
                      CANCEL
                    </button>
                    <button
                      type="button"
                      class="btn-danger-solid ck-btn-compact"
                      onClick={() => confirmClearRoundAnswers(confirmAction.promptIdx)}
                    >
                      YES, CLEAR {promptForClear.answers.length} ANSWERS
                    </button>
                  </div>

                  {config.prompts.length > 1 && totalAnswersCount > promptForClear.answers.length && (
                    <div class="ck-dialog-secondary-clear">
                      <span>Want a completely blank deck?</span>
                      <button type="button" class="ck-danger-text-btn" onClick={confirmClearAllRoundsAnswers}>
                        Clear all {config.prompts.length} rounds ({totalAnswersCount} answers)
                      </button>
                    </div>
                  )}
                </>
              )}

              {confirmAction?.kind === 'clear_all' && (
                <>
                  <p class="ck-dialog-copy">
                    Reset the entire maker draft (<strong>{config.prompts.length}</strong> round
                    {config.prompts.length === 1 ? '' : 's'}, <strong>{totalAnswersCount}</strong> answer
                    {totalAnswersCount === 1 ? '' : 's'}) back to a blank 1-round deck?
                    {editingDiveId
                      ? ` This exits editing /d/${editingDiveId}/ locally — your published link stays live.`
                      : ''}
                    {' '}You can undo immediately after clearing.
                  </p>

                  <div class="ck-dialog-actions-end">
                    <button
                      type="button"
                      value="cancel"
                      class="btn-quiet ck-btn-compact"
                      onClick={cancelConfirmDialog}
                    >
                      CANCEL
                    </button>
                    <button
                      type="button"
                      class="btn-danger-solid ck-btn-compact"
                      onClick={confirmClearAllDeck}
                    >
                      YES, CLEAR ALL
                    </button>
                  </div>
                </>
              )}
            </div>
          </dialog>
        );
      })()}
    </div>
  );
}
