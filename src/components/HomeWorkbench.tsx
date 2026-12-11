import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { DiveConfig } from '../lib/types.ts';
import { Icon } from './Icons.tsx';
import MakerStudio from './MakerStudio.tsx';
import ReelStudio from './ReelStudio.tsx';

type TabKey = 'maker' | 'reel';

interface Props {
  initialTab?: TabKey;
  presetId?: string;
}

export default function HomeWorkbench({ initialTab = 'maker', presetId }: Props) {
  const uid = useId();
  const [activeTab, setActiveTab] = useState<TabKey>(initialTab);
  const [sharedDraftConfig, setSharedDraftConfig] = useState<DiveConfig | null>(null);
  const [sharedDiveCode, setSharedDiveCode] = useState<string | null>(null);
  const tabRefs = useRef<Record<TabKey, HTMLButtonElement | null>>({
    maker: null,
    reel: null,
  });

  useEffect(() => {
    const onJumpMaker = () => {
      setActiveTab('maker');
    };
    const onJumpReel = () => {
      setActiveTab('reel');
    };
    window.addEventListener('ck:jump-maker', onJumpMaker);
    window.addEventListener('ck:jump-reel', onJumpReel);

    const url = new URL(window.location.href);
    if (
      url.searchParams.has('deck') ||
      url.searchParams.has('pack') ||
      url.searchParams.has('prompt') ||
      url.searchParams.has('preset') ||
      url.searchParams.has('template') ||
      url.searchParams.has('blank') ||
      url.searchParams.has('edit') ||
      url.hash === '#studio-workbench'
    ) {
      setActiveTab('maker');
      window.setTimeout(() => {
        document.getElementById('studio-workbench')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 120);
    }

    return () => {
      window.removeEventListener('ck:jump-maker', onJumpMaker);
      window.removeEventListener('ck:jump-reel', onJumpReel);
    };
  }, []);

  function selectTab(next: TabKey, focusIt = false, _via: 'tab' | 'callout' = 'tab') {
    setActiveTab(next);
    const btn = tabRefs.current[next];
    if (btn) {
      btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (focusIt) btn.focus();
    }
  }

  const order: TabKey[] = ['maker', 'reel'];

  function onTabKeyDown(e: KeyboardEvent, current: TabKey) {
    const idx = order.indexOf(current);
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      selectTab(order[(idx + 1) % order.length], true);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      selectTab(order[(idx - 1 + order.length) % order.length], true);
    } else if (e.key === 'Home') {
      e.preventDefault();
      selectTab(order[0], true);
    } else if (e.key === 'End') {
      e.preventDefault();
      selectTab(order[order.length - 1], true);
    }
  }

  return (
    <section id="studio-workbench" class="ck-workbench-wrap" aria-label="Custom Krillion Creator Workbench">
      <p class="fathom ck-workbench-rule">
        <span>Studio Workbench</span>
        <span class="fathom-depth">30-SEC CREATOR</span>
      </p>

      <div class="ck-workbench">
        <div class="ck-tablist" role="tablist" aria-label="Custom Krillion Studio Modes">
          <button
            ref={(el) => {
              tabRefs.current.maker = el;
            }}
            type="button"
            role="tab"
            id={`${uid}-tab-maker`}
            tabIndex={activeTab === 'maker' ? 0 : -1}
            aria-selected={activeTab === 'maker'}
            onKeyDown={(e) => onTabKeyDown(e, 'maker')}
            onClick={() => selectTab('maker')}
            class="ck-tab-btn"
          >
            <Icon name="sliders" size={16} /> MAKE A GAME
          </button>
          <button
            ref={(el) => {
              tabRefs.current.reel = el;
            }}
            type="button"
            role="tab"
            id={`${uid}-tab-reel`}
            tabIndex={activeTab === 'reel' ? 0 : -1}
            aria-selected={activeTab === 'reel'}
            onKeyDown={(e) => onTabKeyDown(e, 'reel')}
            onClick={() => selectTab('reel')}
            class="ck-tab-btn"
          >
            <Icon name="film" size={16} /> 9:16 REEL STUDIO
          </button>
        </div>

        <div role="tabpanel" aria-labelledby={`${uid}-tab-maker`} hidden={activeTab !== 'maker'}>
          <div class="ck-tabpanel-inner">
            <MakerStudio
              presetId={presetId}
              onDraftChange={(cfg, diveId) => {
                setSharedDraftConfig(cfg);
                setSharedDiveCode(diveId ?? null);
              }}
              onSwitchToReel={() => selectTab('reel', false, 'callout')}
            />
          </div>
        </div>

        <div role="tabpanel" aria-labelledby={`${uid}-tab-reel`} hidden={activeTab !== 'reel'}>
          <div class="ck-tabpanel-inner">
            <ReelStudio initialDive={sharedDraftConfig} initialDiveCode={sharedDiveCode} />
          </div>
        </div>
      </div>
    </section>
  );
}
