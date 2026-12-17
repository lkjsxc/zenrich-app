import {
  CalendarDays,
  NotebookPen,
  Layers3,
  Sparkles,
  AudioLines,
  Timer,
  PlayCircle,
} from "lucide-react";
export const modules = [
  {
    id: "study",
    title: "Study autopilot",
    nav: "Study",
    description:
      "Continue through course materials with free AI, saved progress, and a stop button.",
    icon: PlayCircle,
    tag: "Optional automation",
    requires: [],
  },
  {
    id: "planner",
    title: "Study planner",
    nav: "Planner",
    description:
      "Keep deadlines, personal tasks, and your next step together. Export to your calendar.",
    icon: CalendarDays,
    tag: "Everyday",
    requires: [],
  },
  {
    id: "library",
    title: "Personal library",
    nav: "Library",
    description:
      "A lasting home for notes, PDFs, transcripts, and things you capture from ZEN.",
    icon: NotebookPen,
    tag: "Everyday",
    requires: [],
  },
  {
    id: "review",
    title: "Spaced review",
    nav: "Review",
    description:
      "Turn what you learn into question-and-answer cards. Revisit them when it matters.",
    icon: Layers3,
    tag: "Learning",
    requires: [],
  },
  {
    id: "assistant",
    title: "Study partner",
    nav: "AI assistant",
    description:
      "Ask questions grounded in your materials using the AI provider and model you choose.",
    icon: Sparkles,
    tag: "Optional AI",
    requires: ["library"],
  },
  {
    id: "lectures",
    title: "Transcripts & materials",
    nav: "Transcripts",
    description:
      "Transcribe recordings and extract text from PDFs and images. Keep sources together in Library.",
    icon: AudioLines,
    tag: "Local AI",
    requires: ["library"],
  },
  {
    id: "focus",
    title: "Focus sessions",
    nav: "Focus timer",
    description:
      "A small, quiet timer to make room for uninterrupted learning.",
    icon: Timer,
    tag: "Wellbeing",
    requires: [],
  },
] as const;
