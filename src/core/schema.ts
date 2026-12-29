import { localProvider, localSupported } from "../ai/local-provider";
import { z } from "zod";
import type { ProviderProfile } from "../study/model";
import { courseArchiveSchema } from "../archive/model";
import { quizLogSchema } from "../study/quiz-log";
const id = z.string().min(1).max(120);
const text = z.string().max(2_000_000);
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (s) =>
      !Number.isNaN(Date.parse(s)) &&
      new Date(s).toISOString().slice(0, 10) === s,
  );
export const noteSchema = z.object({
  id,
  title: z.string().min(1).max(300),
  body: text,
  course: z.string().max(200),
  kind: z.enum(["note", "document", "capture", "transcript", "lecture"]),
  sourceUrl: z.string().max(2000),
  createdAt: z.number().finite(),
  updatedAt: z.number().finite(),
  archivedAt: z.number().finite().optional(),
  pinned: z.boolean(),
  mediaId: id.optional(),
});
export const taskSchema = z.object({
  id,
  title: z.string().min(1).max(300),
  course: z.string().max(200),
  due: z.union([date, z.literal("")]),
  done: z.boolean(),
  createdAt: z.number().finite(),
  archivedAt: z.number().finite().optional(),
});
export const maxCards = 20000;
export const maxDecks = 10000;
export const deckSchema = z.object({
  id,
  name: z.string().trim().min(1).max(200),
  createdAt: z.number().finite(),
});
const citationSchema = z.object({
  noteId: id.optional(),
  title: noteSchema.shape.title,
  quote: z.string().trim().min(1).max(1000),
});
// Store dates as milliseconds so a workspace backup round-trips without
// relying on Date serialization or a particular time zone.
const fsrsSchema = z.object({
  state: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  stability: z.number().positive().max(36500),
  difficulty: z.number().min(1).max(10),
  lapses: z.number().int().nonnegative(),
  learningSteps: z.number().int().nonnegative(),
  lastReview: z.number().int().min(-8640000000000000).max(8640000000000000),
});
export const cardSchema = z.object({
  id,
  deckId: id.optional(),
  citation: citationSchema.optional(),
  fsrs: fsrsSchema.optional(),
  front: z.string().min(1).max(5000),
  back: z.string().min(1).max(10000),
  course: z.string().max(200),
  due: z.number().finite(),
  interval: z.number().min(0).max(3650),
  reviews: z.number().int().min(0),
  archivedAt: z.number().finite().optional(),
});
export const cardDraftSchema = z.object({
  front: cardSchema.shape.front.trim().min(1),
  back: cardSchema.shape.back.trim().min(1),
  course: cardSchema.shape.course.optional(),
  citation: citationSchema.optional(),
});
export const captureSchema = z.object({
  format: z.literal("zenrich-capture"),
  version: z.literal(1),
  title: z.string().min(1).max(300),
  text,
  url: z.string().max(2000),
  capturedAt: z.number().finite(),
  mediaTime: z.number().nonnegative().optional(),
  site: z.enum(["study", "portal"]),
  deadline: date.optional(),
});
// The speech connection stays out of backups, like other provider settings.
const transcriptionJobSchema = z.object({
  audioId: id,
  mediaId: id,
  transcriptId: id,
  nextSeconds: z.number().finite().nonnegative(),
  duration: z.number().finite().nonnegative(),
  complete: z.boolean(),
});
export const backupSchema = z.object({
  format: z.literal("zenrich"),
  version: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  exportedAt: z.string(),
  notes: z.array(noteSchema).max(10000),
  tasks: z.array(taskSchema).max(10000),
  cards: z.array(cardSchema).max(maxCards),
  decks: z.array(deckSchema).max(maxDecks).optional(),
  courseArchives: z.array(courseArchiveSchema).max(10000).optional(),
  quizLogs: z.array(quizLogSchema).max(10000).optional(),
  transcriptionJobs: z.array(transcriptionJobSchema).max(10000).optional(),
});
export type Note = z.infer<typeof noteSchema>;
export type Task = z.infer<typeof taskSchema>;
export type Card = z.infer<typeof cardSchema>;
export type Deck = z.infer<typeof deckSchema>;
export type CardDraft = z.infer<typeof cardDraftSchema>;
export type Capture = z.infer<typeof captureSchema>;
export type Backup = z.infer<typeof backupSchema>;
export type Vector = {
  id: string;
  noteId: string;
  text: string;
  start?: number;
  end?: number;
  values: number[] | Int8Array;
  model: string;
  fingerprint: string;
};
export type Media = { id: string; name: string; type: string; blob: Blob };
export type Protocol = "responses" | "openai" | "gemini" | "anthropic";
export type Provider = {
  protocol: Protocol;
  baseUrl: string;
  model: string;
  maxTokens: number;
  contextChars: number;
  instruction: string;
  freeOnly?: boolean;
};
export type Settings = {
  assistantThinking?: boolean;
  id: "main";
  modules: string[];
  provider: Provider;
  /** Retain the last primary online profile for decks while chat runs locally. */
  lastOnlineProvider?: Provider;
  review?: { retention?: number };
  studyProviders?: ProviderProfile[];
  studyRunId?: string;
  studyExtraNoteIds?: string[];
  /** Desktop: transcribe lectures as a Study run finishes them (default on). */
  studyTranscripts?: boolean;
  /** Desktop: answer a Study run's short quizzes with AI (default on). */
  studyQuizzes?: boolean;
  speech?: { baseUrl: string; model: string };
  /** Desktop: volume of ZEN Study videos, 0–1. Unset: as Study plays them. */
  videoVolume?: { level: number; muted?: boolean };
  theme: "light" | "dark" | "system";
};
export type TranscriptionJob = {
  audioId: string;
  mediaId: string;
  transcriptId: string;
  baseUrl: string;
  model: string;
  nextSeconds: number;
  duration: number;
  complete: boolean;
};
export const defaultSettings: Settings = {
  id: "main",
  modules: ["library", "review", "assistant", "lectures"],
  theme: "system",
  provider: localSupported()
    ? { ...localProvider }
    : {
        protocol: "openai",
        baseUrl: "https://api.openai.com/v1",
        model: "",
        maxTokens: 1200,
        contextChars: 16000,
        instruction: "",
      },
};
