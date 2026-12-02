import { DEMO_DIVE } from '../data/packs.ts';
import { trackEvent } from '../lib/analytics.ts';
import DivePlayer from './DivePlayer.tsx';

export default function HomeHeroStage() {
  function jumpToMaker() {
    trackEvent('hero_jump_maker', { target: 'studio-workbench' });
    window.dispatchEvent(new CustomEvent('ck:jump-maker'));
    const el = document.getElementById('studio-workbench');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  return <DivePlayer initialDive={DEMO_DIVE} isHeroHome onJumpToMaker={jumpToMaker} />;
}
