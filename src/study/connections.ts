import { isLocalProvider } from "../ai/local-provider";
import { profileKey } from "../ai/providers";
import type { Settings } from "../core/schema";
import { isAutomaticFreeProfile, type ProviderProfile } from "./model";

/** The connections that answer Study quizzes, primary first. */
export function studyProfiles(settings: Settings): ProviderProfile[] {
  return [
    { id: "primary", label: "Primary connection", provider: settings.provider },
    // Local study material must never cross over to a saved cloud fallback.
    ...(isLocalProvider(settings.provider)
      ? []
      : (settings.studyProviders ?? [])),
  ];
}
/** Automated Study uses only local AI or verified free connections with keys. */
export function checkStudyProfiles(profiles: ProviderProfile[]) {
  if (profiles.some((p) => !isAutomaticFreeProfile(p)))
    throw new Error(
      "Study answers quizzes with local AI or a verified free connection. Choose one in Settings → AI and transcription.",
    );
  for (const p of profiles)
    if (!isLocalProvider(p.provider) && !profileKey(p.id, p.provider.baseUrl))
      throw new Error(`Enter the saved key for ${p.label} in Settings.`);
}
