import { VERTICAL_DECKS, type VerticalDeckId } from '../data/verticalDecks.ts';
import DivePlayer from './DivePlayer.tsx';

interface Props {
  deckId: VerticalDeckId;
}

export default function VerticalDeckStage({ deckId }: Props) {
  const deck = VERTICAL_DECKS[deckId];
  return (
    <DivePlayer
      initialDive={deck.dive}
      isHeroHome={false}
      verticalEyebrow={deck.eyebrow}
      verticalTitle={deck.h1}
      verticalSubline={deck.heroSubline}
      verticalDisclaimer={deck.disclaimer}
      customizeHref={`/?deck=${deck.id}#studio-workbench`}
      pufferClassroomHref={`/p/?deck=${deck.id}&style=blitz`}
    />
  );
}
