import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { createBlankDiveConfig, SCENARIO_TEMPLATES, WORD_PACKS } from '../data/packs.ts';
import { getVerticalDeck } from '../data/verticalDecks.ts';
import { trackEvent } from '../lib/analytics.ts';
import {
  attachDialogLightDismissFallback,
  copyTextSafe,
  findEditTokenForDive,
  formatVoiceOverSafeStatus,
  getOwnedDives,
  saveOwnedDive,
} from '../lib/clipboard.ts';
import {
  deriveAutoDiveTitle,
  describeIncompletePrompt,
  encodeDiveFallbackPayload,
  normalizeImportedDiveJson,
  partitionPromptsForPublish,
} from '../lib/codec.ts';
import { parseBulkAnswers, serializeAnswersToBulk } from '../lib/matcher.ts';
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
  | { kind: 'switch_template'; templateId: string; templateTitle: string }
  | { kind: 'load_pack'; promptIdx: number; packId: string; packTitle: string }
  | { kind: 'delete_round'; promptIdx: number }
  | { kind: 'start_blank' };

const SCENARIO_ICON: Record<string, IconName> = {
  'birthday-gift': 'gift',
  'club-pr': 'megaphone',
  'friends-1v1': 'users',
  classroom: 'graduation',
  fandom: 'sparkles',
};

interface Props {
  presetId?: string;
  initialPromptText?: string;
  onSwitchToReel?: () => void;
}

export default function MakerStudio({ presetId, initialPromptText, onSwitchToReel }: Props) {
  const uid = useId();
  const [activeTemplateId, setActiveTemplateId] = useState<string>(
    () => presetId || SCENARIO_TEMPLATES[0].id,
  );
  const [config, setConfig] = useState<DiveConfig>(() => {
    const matched = SCENARIO_TEMPLATES.find((t) => t.id === presetId);
    return structuredClone((matched || SCENARIO_TEMPLATES[0]).config);
  });
  const [expandedPromptIdx, setExpandedPromptIdx] = useState(0);
  const [showAllAnswersByPrompt, setShowAllAnswersByPrompt] = useState<Record<string, boolean>>({});
  const [editingNoteTarget, setEditingNoteTarget] = useState<{ promptId: string; ansIdx: number } | null>(null);
  const [editorTabByPrompt, setEditorTabByPrompt] = useState<Record<string, 'chips' | 'bulk'>>({});
  const [bulkDrafts, setBulkDrafts] = useState<Record<string, string>>({});
  const [newAnsText, setNewAnsText] = useState<Record<string, string>>({});
  const [newAnsTier, setNewAnsTier] = useState<Record<string, RarityTier>>({});
  const [newAnsNote, setNewAnsNote] = useState<Record<string, string>>({});

  const [autoSaveLabel, setAutoSaveLabel] = useState('Ready');
  const [ownedDives, setOwnedDives] = useState<OwnedDiveRecord[]>([]);
  const [editingDiveId, setEditingDiveId] = useState<string | null>(null);
  const [editingToken, setEditingToken] = useState<string | null>(null);

  const [publishing, setPublishing] = useState(false);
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
  const [confirmAction, setConfirmAction] = useState<MakerConfirmAction | null>(null);
  const [selectResetSeq, setSelectResetSeq] = useState(0);
  const [canNativeShare, setCanNativeShare] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const shareDialogRef = useRef<HTMLDialogElement | null>(null);
  const confirmDialogRef = useRef<HTMLDialogElement | null>(null);
  const confirmedGuardRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const errorBannerRef = useRef<HTMLDivElement | null>(null);
  const firstEditAtRef = useRef<number | null>(null);
  const openLiveAfterPublishRef = useRef<boolean>(false);

  function markFirstEdit(field: string) {
    if (firstEditAtRef.current === null) {
      firstEditAtRef.current = performance.now();
      trackEvent('maker_first_edit', { field });
    }
  }

  function markDirty(promptId?: string) {
    setHasDirtyEdits(true);
    if (promptId) {
      setDirtyPromptIds((prev) => (prev[promptId] ? prev : { ...prev, [promptId]: true }));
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
    const qPreset = url.searchParams.get('preset');
    const qBlank = url.searchParams.get('blank');
    const qPrompt = url.searchParams.get('prompt') || initialPromptText;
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
      setConfig(createBlankDiveConfig(3));
      setActiveTemplateId('blank');
      setExpandedPromptIdx(0);
      setBulkDrafts({});
      setShowAllAnswersByPrompt({});
      setEditingNoteTarget(null);
      setHasDirtyEdits(false);
      setDirtyPromptIds({});
      setAutoSaveLabel('Blank 3-round deck');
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
        return;
      }
    }

    if (qPrompt) {
      setConfig((prev) => {
        const next = structuredClone(prev);
        next.prompts[0].prompt = qPrompt;
        setDirtyPromptIds({ [next.prompts[0].id]: true });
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
    if (!hasDirtyEdits) return;
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(config));
        setAutoSaveLabel('Draft saved');
      } catch {}
    }, 300);
    return () => window.clearTimeout(timer);
  }, [config, hasDirtyEdits]);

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
          setAutoSaveLabel(`Editing /d/${id}/`);
        }
      }
    } catch {}
  }

  function resetWorkspaceDraft(nextTemplateId: string, nextConfig: DiveConfig, statusLabel: string) {
    setActiveTemplateId(nextTemplateId);
    setEditingDiveId(null);
    setEditingToken(null);
    setBulkDrafts({});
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
    try {
      localStorage.removeItem(DRAFT_STORAGE_KEY);
    } catch {}
    setConfig(nextConfig);
    setAutoSaveLabel(statusLabel);
  }

  function performApplyScenarioTemplate(templateId: string) {
    const found = SCENARIO_TEMPLATES.find((t) => t.id === templateId);
    if (!found) return;
    markFirstEdit('template');
    trackEvent('maker_template_select', { template_id: templateId });
    resetWorkspaceDraft(found.id, structuredClone(found.config), `Loaded ${found.title}`);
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
    resetWorkspaceDraft('blank', createBlankDiveConfig(3), 'Blank 3-round deck');
    window.requestAnimationFrame(() => {
      titleInputRef.current?.focus();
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
      confirmedGuardRef.current = false;
      setConfirmAction({ kind: 'start_blank' });
      return;
    }
    performStartBlank();
  }

  function applyScenarioTemplate(templateId: string) {
    const found = SCENARIO_TEMPLATES.find((t) => t.id === templateId);
    if (!found) return;
    if (hasDirtyEdits) {
      confirmedGuardRef.current = false;
      setConfirmAction({
        kind: 'switch_template',
        templateId: found.id,
        templateTitle: found.title,
      });
      return;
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

  function focusPromptRound(
    idx: number,
    targetField: 'prompt' | 'answer' = 'prompt',
    sourcePrompts: PromptConfig[] = config.prompts
  ) {
    const p = sourcePrompts[idx];
    if (!p) return;
    setExpandedPromptIdx(idx);
    setEditingNoteTarget(null);
    const mode = editorTabByPrompt[p.id] || 'chips';
    const inputId =
      targetField === 'answer'
        ? mode === 'bulk'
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
    const nextPrompts = sourceConfig.prompts.map((p) => {
      const pendingText = (newAnsText[p.id] || '').trim();
      if (!pendingText) return p;
      changed = true;
      const tier = newAnsTier[p.id] || 'rare';
      const note = (newAnsNote[p.id] || '').trim().slice(0, 60);
      const nextAnswers: AnswerEntry[] = [
        { text: pendingText, tier, ...(note ? { note } : {}) },
        ...p.answers.filter((a) => a.text.toLowerCase() !== pendingText.toLowerCase()),
      ];
      return { ...p, answers: nextAnswers };
    });

    if (!changed) return sourceConfig;

    const nextConfig: DiveConfig = { ...sourceConfig, prompts: nextPrompts };
    markFirstEdit('answer_add');
    setHasDirtyEdits(true);
    setConfig(nextConfig);
    setDirtyPromptIds((prev) => {
      const next = { ...prev };
      for (const p of sourceConfig.prompts) {
        if ((newAnsText[p.id] || '').trim()) next[p.id] = true;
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
    trackEvent('maker_answer_action', { action: 'add_autocommit' });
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
      answers,
    });
    setBulkDrafts((prev) => ({ ...prev, [pid]: serializeAnswersToBulk(answers) }));
    setEditingNoteTarget(null);
    setPublishError('');
    setHasDirtyEdits(true);
    setDirtyPromptIds((prev) => ({ ...prev, [pid]: false }));
  }

  function loadPackIntoPrompt(promptIdx: number, packId: string) {
    if (!packId) return;
    const pack = WORD_PACKS.find((p) => p.id === packId);
    const target = config.prompts[promptIdx];
    if (!pack || !target) return;
    if (target.answers.length > 0 && dirtyPromptIds[target.id]) {
      confirmedGuardRef.current = false;
      setConfirmAction({
        kind: 'load_pack',
        promptIdx,
        packId: pack.id,
        packTitle: pack.title,
      });
      return;
    }
    performLoadPackIntoPrompt(promptIdx, pack.id);
  }

  function addPromptCard() {
    if (config.prompts.length >= 30) return;
    markFirstEdit('round_add');
    markDirty();
    const fallbackPack = WORD_PACKS[config.prompts.length % WORD_PACKS.length];
    const newId = `p-${Date.now()}-${config.prompts.length + 1}`;
    const nextIdx = config.prompts.length;
    setConfig((prev) => ({
      ...prev,
      prompts: [
        ...prev.prompts,
        {
          id: newId,
          prompt: fallbackPack.prompt,
          matchMode: 'smart',
          packId: fallbackPack.id,
          answers: structuredClone(fallbackPack.answers.slice(0, 18)),
        },
      ],
    }));
    setExpandedPromptIdx(nextIdx);
    setEditingNoteTarget(null);
    trackEvent('maker_round_action', { action: 'add', rounds: nextIdx + 1 });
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
    if (expandedPromptIdx >= nextLen) {
      setExpandedPromptIdx(Math.max(0, nextLen - 1));
    } else if (expandedPromptIdx > idx) {
      setExpandedPromptIdx((cur) => Math.max(0, cur - 1));
    }
    trackEvent('maker_round_action', { action: 'delete', rounds: nextLen });
  }

  function removePromptCard(idx: number) {
    if (config.prompts.length <= 1) return;
    const target = config.prompts[idx];
    if (target && target.answers.length > 0) {
      confirmedGuardRef.current = false;
      setConfirmAction({ kind: 'delete_round', promptIdx: idx });
      return;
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
    if (expandedPromptIdx === idx) {
      setExpandedPromptIdx(target);
    } else if (expandedPromptIdx === target) {
      setExpandedPromptIdx(idx);
    }
    trackEvent('maker_round_action', { action: 'move', rounds: config.prompts.length });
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
    setPublishError('');
    setNewAnsText((prev) => ({ ...prev, [p.id]: '' }));
    setNewAnsNote((prev) => ({ ...prev, [p.id]: '' }));
    setEditingNoteTarget(null);
    trackEvent('maker_answer_action', { action: 'add' });
  }

  function cycleAnswerTier(promptIdx: number, ansIdx: number) {
    markFirstEdit('answer_tier');
    const p = config.prompts[promptIdx];
    markDirty(p.id);
    const cur = p.answers[ansIdx];
    const nextTier = TIER_ORDER[(TIER_ORDER.indexOf(cur.tier) + 1) % TIER_ORDER.length];
    const nextAnswers = p.answers.map((a, i) => (i === ansIdx ? { ...a, tier: nextTier } : a));
    updatePrompt(promptIdx, { answers: nextAnswers });
    trackEvent('maker_answer_action', { action: 'cycle_tier' });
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
    trackEvent('maker_answer_action', { action: 'remove' });
  }

  useLayoutEffect(() => {
    const dlg = confirmDialogRef.current;
    if (!dlg) return;
    if (confirmAction !== null) {
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [confirmAction]);

  function cancelConfirmDialog() {
    const active = confirmAction;
    confirmedGuardRef.current = true;
    if (active) {
      if (active.kind !== 'clear_answers') {
        trackEvent('maker_overwrite_guard', { kind: active.kind, confirmed: false });
      }
      if (active.kind === 'load_pack') {
        setSelectResetSeq((s) => s + 1);
      }
    }
    setConfirmAction(null);
    if (confirmDialogRef.current?.open) {
      confirmDialogRef.current.close();
    }
  }

  function openClearAnswersDialog(promptIdx: number) {
    const p = config.prompts[promptIdx];
    if (!p || p.answers.length === 0) return;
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
    trackEvent('maker_answer_action', { action: 'clear_round', count: clearedCount });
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
    trackEvent('maker_answer_action', { action: 'clear_all_rounds', count: totalCleared });
    confirmedGuardRef.current = true;
    confirmDialogRef.current?.close();
    setConfirmAction(null);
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
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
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
      setPublishing(false);
    }
  }

  async function handlePublish(e: Event) {
    e.preventDefault();
    setPublishError('');
    setIncompleteRoundIndices([]);

    const workingConfig = commitPendingQuickAnswers(config);
    const audit = partitionPromptsForPublish(workingConfig.prompts);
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
    if (publishing) return;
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

  return (
    <div class="ck-maker">
      {/* 1. Start Blank + 4 Scenario Templates */}
      <div class="ck-scenario-bar">
        <div class="ck-scenario-bar-head">
          <span class="ck-section-kicker">30-SECOND TEMPLATES · NO SIGN-UP</span>
          <span class="ck-autosave-pill" role="status">
            <Icon name="check" size={14} /> {autoSaveLabel}
          </span>
        </div>
        <div class={`ck-blank-start-bar ${activeTemplateId === 'blank' ? 'is-active' : ''}`}>
          <div class="ck-blank-start-copy">
            <span class="ck-blank-start-kicker">
              <Icon name="plus" size={14} /> SKIP PRESET WORDS · BUILD FROM SCRATCH
            </span>
            <span class="ck-blank-start-sub">
              Opens 3 clean empty rounds (0 preset answers to delete) — ready for inside jokes or class names
            </span>
          </div>
          <button
            type="button"
            class="btn-cyan ck-btn-compact ck-blank-start-btn"
            aria-pressed={activeTemplateId === 'blank'}
            onClick={handleStartBlank}
          >
            {activeTemplateId === 'blank' ? 'BLANK DECK ACTIVE ✓' : '+ START BLANK'}
          </button>
        </div>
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

      {/* Previously Published Dives Quick Re-Open */}
      {ownedDives.length > 0 && (
        <div class="ck-owned-strip">
          <span class="ck-owned-label">
            <Icon name="key" size={14} /> RECENT SHORT LINKS:
          </span>
          <div class="ck-owned-chips">
            {ownedDives.slice(0, 4).map((d) => (
              <button
                key={d.id}
                type="button"
                class={`ck-owned-chip ${editingDiveId === d.id ? 'active' : ''}`}
                onClick={() => {
                  trackEvent('maker_resume_owned');
                  loadRemoteDiveForEdit(d.id, d.editToken);
                }}
              >
                /d/{d.id}/ · {d.title.slice(0, 22)}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 2. Main Maker Form */}
      <form class="ck-maker-form" onSubmit={handlePublish} noValidate aria-label="Custom Krillion Game Maker">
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
                              trackEvent('maker_config_change', { key: 'timer', value: sec });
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
                          trackEvent('maker_config_change', { key: 'smart_match', value: nextMode });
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
                          trackEvent('maker_config_change', { key: 'gift_enabled', value: checked });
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

        {/* 3. Progressive Prompt Cards (Round 1 expanded by default; rest compact) */}
        <div class="ck-prompts-stack">
          {config.prompts.map((p, idx) => {
            const isExpanded = expandedPromptIdx === idx;
            const isIncomplete = incompleteRoundIndices.includes(idx);
            const viewMode = editorTabByPrompt[p.id] || 'chips';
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
                      onClick={() => {
                        setExpandedPromptIdx(idx);
                        setEditingNoteTarget(null);
                      }}
                    >
                      <Icon name="chevronRight" size={14} class="ck-round-chevron" />
                      <span class="ck-round-badge">ROUND {idx + 1}</span>
                      <span class="ck-round-summary-title">{p.prompt || 'Untitled prompt'}</span>
                      <span class="ck-round-summary-meta">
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
                        onClick={() => {
                          setExpandedPromptIdx(idx);
                          setEditingNoteTarget(null);
                        }}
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
                  <div class="ck-round-active-head">
                    <Icon name="chevronDown" size={15} class="ck-round-chevron is-open" />
                    <span class="ck-round-badge is-active">ROUND {idx + 1}</span>
                    <span class="ck-round-editing-tag">
                      <span class="ck-editing-pip" aria-hidden="true" />
                      EDITING
                    </span>
                    <span class="ck-round-count-meta">{p.answers.length} ANSWERS</span>
                  </div>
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

                <div class="ck-prompt-card-body">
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
                        class={`ck-mini-tab ${viewMode === 'chips' ? 'active' : ''}`}
                        onClick={() => {
                          setEditorTabByPrompt({ ...editorTabByPrompt, [p.id]: 'chips' });
                          trackEvent('maker_round_action', { action: 'mode_chips', rounds: config.prompts.length });
                        }}
                      >
                        INTERACTIVE TIERS
                      </button>
                      <button
                        type="button"
                        class={`ck-mini-tab ${viewMode === 'bulk' ? 'active' : ''}`}
                        onClick={() => {
                          setBulkDrafts({ ...bulkDrafts, [p.id]: serializeAnswersToBulk(p.answers) });
                          setEditorTabByPrompt({ ...editorTabByPrompt, [p.id]: 'bulk' });
                          trackEvent('maker_round_action', { action: 'mode_bulk', rounds: config.prompts.length });
                        }}
                      >
                        BULK PASTE LINES
                      </button>
                    </div>
                    <div class="ck-mode-bar-actions">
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

                  {viewMode === 'chips' && (
                    <p class="ck-tap-tip">Tap any rarity badge to cycle Plankton → 1 in a Krillion</p>
                  )}

                  {viewMode === 'chips' ? (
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
                              if (activeNoteEntry.note) trackEvent('maker_answer_action', { action: 'save_note' });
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
                            Switch to <strong>BULK PASTE LINES</strong> to edit aliases.
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div class="ck-bulk-editor">
                      <label for={`${uid}-bulk-${p.id}`} class="ck-field-label">
                        ONE ANSWER PER LINE: <code>Word, tier</code> or{' '}
                        <code>Word | tier | Answer Note | alias1;alias2</code>
                      </label>
                      <textarea
                        id={`${uid}-bulk-${p.id}`}
                        name={`bulk-${idx}`}
                        rows={8}
                        value={bulkValue}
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
                    </div>
                  )}
                </div>
              </section>
            );
          })}
        </div>

        {/* Add Round + Action Bar */}
        <div class="ck-maker-bottom-bar">
          <div class="ck-maker-left-btns">
            <button type="button" class="btn-quiet" onClick={addPromptCard}>
              + ADD ROUND ({config.prompts.length}/30)
            </button>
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
                setPreviewOpen((v) => {
                  const next = !v;
                  trackEvent('maker_preview_toggle', { open: next, rounds: config.prompts.length });
                  return next;
                });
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
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              class="visually-hidden"
              id={`${uid}-import-json`}
              onChange={handleImportFile}
            />
          </div>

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
                  {validCount > 0 && (
                    <button
                      type="button"
                      class="btn-cyan ck-btn-compact"
                      disabled={publishing}
                      onClick={handleTrimEmptyAndPublish}
                    >
                      {dropLabel}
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

          {canNativeShare && publishedUrl && (
            <button type="button" class="btn-descend ck-remix-launch-btn" onClick={shareMakerNative}>
              SHARE TO GROUP CHAT →
            </button>
          )}

          <div class="ck-share-field-box">
            <label for={`${uid}-pub-url`} class="ck-field-label">
              {publishStorage === 'fallback_hash' ? 'PORTABLE PLAYER LINK (LONG URL)' : 'PUBLIC PLAYER LINK'}
            </label>
            <div class="ck-score-input-row">
              <input id={`${uid}-pub-url`} type="text" readOnly value={publishedUrl} class="ck-pixel-input" />
              <button
                type="button"
                class="btn-descend ck-btn-compact"
                data-copied={copiedKey === 'pub' ? '' : undefined}
                onClick={() => copyField('pub', publishedUrl)}
              >
                {copiedKey === 'pub' ? 'COPIED ✓' : 'COPY LINK'}
              </button>
            </div>
          </div>

          {publishStorage === 'd1' && editingDiveId && (
            <div class="ck-share-field-box">
              <label for={`${uid}-pub-code`} class="ck-field-label">
                SHORT CODE (FOR TIKTOK / IG / SNAPCHAT: CUSTOMKRILLION.COM/C)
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
                  class="btn-cyan ck-btn-compact"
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
                  class="btn-cyan ck-btn-compact"
                  data-copied={copiedKey === 'edit' ? '' : undefined}
                  onClick={() => copyField('edit', privateEditUrl)}
                >
                  {copiedKey === 'edit' ? 'SAVED ✓' : 'COPY EDIT'}
                </button>
              </div>
            </div>
          )}

          <span class="ck-copy-tip-inline" role="status">
            {copyStatus}
          </span>

          <p class="ck-dialog-reel-tip">
            Sharing on TikTok, Reels, or Club Story? Capture a clean 9:16 vertical preview in Reel Studio.
          </p>

          <div class="ck-dialog-actions-end">
            <a href={publishedUrl} class="btn-cyan ck-btn-compact" data-track-click="maker_open_live">
              {publishStorage === 'fallback_hash' ? 'OPEN PLAYABLE LINK →' : 'PLAY & SET #1 TARGET →'}
            </a>
            {publishStorage === 'd1' && editingDiveId && (
              <>
                <a
                  href={`/p/?dive=${encodeURIComponent(editingDiveId)}&automatch=1`}
                  class="btn-cyan ck-btn-compact"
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
            <a
              href={
                publishStorage === 'd1' && editingDiveId
                  ? `/reel-studio/?code=${encodeURIComponent(editingDiveId)}`
                  : '/reel-studio/'
              }
              class="btn-descend ck-btn-compact"
              data-track-click="maker_open_reel"
              onClick={() => trackEvent('maker_open_reel', { template: activeTemplateId })}
            >
              RECORD 9:16 REEL →
            </a>
            <form method="dialog">
              <button type="submit" value="done" class="btn-quiet ck-btn-compact">
                KEEP EDITING
              </button>
            </form>
          </div>
        </div>
      </dialog>

      {/* Unified 2-Step Confirmation Modal (Clear Answers + Overwrite / Delete Guards) */}
      {(() => {
        const totalAnswersCount = config.prompts.reduce((sum, item) => sum + item.answers.length, 0);
        const promptForClear =
          confirmAction?.kind === 'clear_answers' &&
          confirmAction.promptIdx >= 0 &&
          confirmAction.promptIdx < config.prompts.length
            ? config.prompts[confirmAction.promptIdx]
            : null;
        const promptForPack =
          confirmAction?.kind === 'load_pack' &&
          confirmAction.promptIdx >= 0 &&
          confirmAction.promptIdx < config.prompts.length
            ? config.prompts[confirmAction.promptIdx]
            : null;
        const promptForDelete =
          confirmAction?.kind === 'delete_round' &&
          confirmAction.promptIdx >= 0 &&
          confirmAction.promptIdx < config.prompts.length
            ? config.prompts[confirmAction.promptIdx]
            : null;

        let eyebrow = 'CONFIRM ACTION';
        let titleText = 'Confirm Action?';
        if (confirmAction?.kind === 'clear_answers') {
          eyebrow = 'CONFIRM CLEAR';
          titleText = `Clear Round ${confirmAction.promptIdx + 1} Answers?`;
        } else if (confirmAction?.kind === 'switch_template') {
          eyebrow = 'UNSAVED CHANGES';
          titleText = `Switch to “${confirmAction.templateTitle}”?`;
        } else if (confirmAction?.kind === 'start_blank') {
          eyebrow = 'UNSAVED CHANGES';
          titleText = 'Start a Blank 3-Round Dive?';
        } else if (confirmAction?.kind === 'load_pack') {
          eyebrow = 'REPLACE ROUND';
          titleText = `Load “${confirmAction.packTitle}” Into Round ${confirmAction.promptIdx + 1}?`;
        } else if (confirmAction?.kind === 'delete_round') {
          eyebrow = 'CONFIRM DELETE';
          titleText = `Delete Round ${confirmAction.promptIdx + 1}?`;
        }

        return (
          <dialog
            ref={confirmDialogRef}
            closedby="any"
            aria-labelledby={`${uid}-confirm-title`}
            class="ck-site-dialog"
            onClose={() => {
              if (confirmDialogRef.current) confirmDialogRef.current.returnValue = '';
              if (confirmDialogRef.current?.open) return;
              if (!confirmedGuardRef.current && confirmAction) {
                confirmedGuardRef.current = true;
                if (confirmAction.kind !== 'clear_answers') {
                  trackEvent('maker_overwrite_guard', { kind: confirmAction.kind, confirmed: false });
                }
                if (confirmAction.kind === 'load_pack') {
                  setSelectResetSeq((s) => s + 1);
                }
              }
              setConfirmAction(null);
            }}
          >
            <div class="ck-site-dialog-panel">
              <header class="ck-site-dialog-header">
                <div>
                  <p class="ck-site-dialog-eyebrow">{eyebrow}</p>
                  <h2 id={`${uid}-confirm-title`}>{titleText}</h2>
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

              {confirmAction?.kind === 'switch_template' && (
                <>
                  <p class="ck-dialog-copy">
                    Loading preset <strong>{confirmAction.templateTitle}</strong> will replace your current{' '}
                    {config.prompts.length} rounds and any unsaved edits in “{config.title || 'this draft'}”.
                  </p>

                  <div class="ck-dialog-actions-end">
                    <button
                      type="button"
                      value="cancel"
                      class="btn-quiet ck-btn-compact"
                      onClick={cancelConfirmDialog}
                    >
                      KEEP MY DRAFT
                    </button>
                    <button
                      type="button"
                      class="btn-danger-solid ck-btn-compact"
                      onClick={() => {
                        confirmedGuardRef.current = true;
                        trackEvent('maker_overwrite_guard', { kind: 'switch_template', confirmed: true });
                        performApplyScenarioTemplate(confirmAction.templateId);
                        confirmDialogRef.current?.close();
                        setConfirmAction(null);
                      }}
                    >
                      YES, REPLACE DRAFT
                    </button>
                  </div>
                </>
              )}

              {confirmAction?.kind === 'start_blank' && (
                <>
                  <p class="ck-dialog-copy">
                    Starting a blank 3-round deck will replace your current {config.prompts.length} rounds and unsaved
                    edits in “{config.title || 'this draft'}”.
                  </p>

                  <div class="ck-dialog-actions-end">
                    <button
                      type="button"
                      value="cancel"
                      class="btn-quiet ck-btn-compact"
                      onClick={cancelConfirmDialog}
                    >
                      KEEP MY DRAFT
                    </button>
                    <button
                      type="button"
                      class="btn-danger-solid ck-btn-compact"
                      onClick={() => {
                        confirmedGuardRef.current = true;
                        trackEvent('maker_overwrite_guard', { kind: 'start_blank', confirmed: true });
                        performStartBlank();
                        confirmDialogRef.current?.close();
                        setConfirmAction(null);
                      }}
                    >
                      YES, START BLANK
                    </button>
                  </div>
                </>
              )}

              {confirmAction?.kind === 'load_pack' && promptForPack && (
                <>
                  <p class="ck-dialog-copy">
                    This will replace the prompt and <strong>{promptForPack.answers.length}</strong> edited answers
                    currently inside Round {confirmAction.promptIdx + 1}.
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
                      onClick={() => {
                        confirmedGuardRef.current = true;
                        trackEvent('maker_overwrite_guard', { kind: 'load_pack', confirmed: true });
                        performLoadPackIntoPrompt(confirmAction.promptIdx, confirmAction.packId);
                        confirmDialogRef.current?.close();
                        setConfirmAction(null);
                      }}
                    >
                      YES, REPLACE ROUND
                    </button>
                  </div>
                </>
              )}

              {confirmAction?.kind === 'delete_round' && promptForDelete && (
                <>
                  <p class="ck-dialog-copy">
                    Remove Round {confirmAction.promptIdx + 1} (“{promptForDelete.prompt || 'Untitled prompt'}”) and
                    its <strong>{promptForDelete.answers.length}</strong> answers from this dive?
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
                      onClick={() => {
                        confirmedGuardRef.current = true;
                        trackEvent('maker_overwrite_guard', { kind: 'delete_round', confirmed: true });
                        performRemovePromptCard(confirmAction.promptIdx);
                        confirmDialogRef.current?.close();
                        setConfirmAction(null);
                      }}
                    >
                      YES, DELETE ROUND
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
