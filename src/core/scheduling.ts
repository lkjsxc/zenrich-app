import {
  createEmptyCard,
  fsrs,
  Rating,
  State,
  type Card as Memory,
} from "ts-fsrs";
import type { Card } from "./schema";

const day = 86_400_000;
const maxDays = 3650;
const scheduler = (retention: number) =>
  fsrs({
    request_retention: retention,
    maximum_interval: maxDays,
    enable_fuzz: false,
    learning_steps: ["10m"],
    relearning_steps: ["10m"],
  });
export const grades = ["again", "hard", "good", "easy"] as const;
export type Grade = (typeof grades)[number];
const ratings = {
  again: Rating.Again,
  hard: Rating.Hard,
  good: Rating.Good,
  easy: Rating.Easy,
} as const;

// ts-fsrs counts UTC midnights between reviews. Due times here are exact, so
// count whole 24-hour days instead: ten minutes across midnight is not a day.
const lastReview = (last: number, now: number) =>
  new Date(now - Math.max(0, Math.floor((now - last) / day)) * day);

function memory(card: Card, now: number): Memory {
  const initial = createEmptyCard(new Date(card.due));
  initial.reps = card.reviews;
  initial.scheduled_days = card.interval;
  const saved = card.fsrs;
  if (saved) {
    return {
      ...initial,
      state: saved.state,
      stability: saved.stability,
      difficulty: saved.difficulty,
      learning_steps: saved.learningSteps,
      lapses: saved.lapses,
      last_review: lastReview(saved.lastReview, now),
    };
  }
  if (!card.interval) return initial;
  // The previous scheduler recorded only a day interval and due time. Use
  // that interval as the first stability estimate at FSRS's 90% retention.
  return {
    ...initial,
    state: State.Review,
    stability: card.interval,
    difficulty: 5,
    last_review: lastReview(card.due - card.interval * day, now),
  };
}

/** Pure preview. Grade against the same timestamp to commit this schedule. */
export function reviewCard(
  card: Card,
  grade: Grade,
  now = Date.now(),
  retention = 0.9,
): Card {
  if (!Number.isFinite(retention) || retention < 0.7 || retention > 0.97)
    throw new Error("Retention must be between 70% and 97%.");
  const next = scheduler(retention).next(
    memory(card, now),
    new Date(now),
    ratings[grade],
  ).card;
  if (next.state === State.New) throw new Error("Missing review state.");
  // FSRS can add a day to keep Good/Easy distinct at the interval cap.
  return {
    ...card,
    interval: Math.min(maxDays, next.scheduled_days),
    due: Math.min(now + maxDays * day, next.due.getTime()),
    reviews: next.reps,
    fsrs: {
      state: next.state,
      stability: next.stability,
      difficulty: next.difficulty,
      learningSteps: next.learning_steps,
      lapses: next.lapses,
      lastReview: now,
    },
  };
}
