// Spaced review: decks, a deck's cards, a review session, and making cards
// from Library pages. The open view survives switching tabs and tiles.
import { Decks } from "../ui/review/Decks";
import { DeckPage } from "../ui/review/DeckPage";
import { Session } from "../ui/review/Session";
import { Generate } from "../ui/review/Generate";
import { useView } from "../ui/review/model";

export function Review() {
  const view = useView();
  return (
    <div className="review-view">
      {view.kind === "session" ? (
        <Session deck={view.deck} back={view.back} />
      ) : view.kind === "generate" ? (
        <Generate
          key={view.seed}
          deck={view.deck}
          back={view.back}
          pages={view.pages}
          seed={view.seed}
        />
      ) : view.kind === "deck" ? (
        <DeckPage deck={view.deck} />
      ) : (
        <Decks />
      )}
    </div>
  );
}
