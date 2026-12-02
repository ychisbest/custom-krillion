import { DEMO_DIVE } from '../data/packs.ts';
import DivePlayer from './DivePlayer.tsx';

export default function HomeHeroStage() {
  function jumpToMaker() {
    window.dispatchEvent(new CustomEvent('ck:jump-maker'));
    const el = document.getElementById('studio-workbench');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  return <DivePlayer initialDive={DEMO_DIVE} isHeroHome onJumpToMaker={jumpToMaker} />;
}
