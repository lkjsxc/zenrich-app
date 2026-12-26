import { z } from "zod";

/** Pictures of one quiz beyond this are not looked at. */
export const MAX_PICTURES = 24;

/**
 * Where a quiz shows a picture ("statement", "q1", "q1 choice 2") and its
 * address on the page. The address may be signed: use it, never save it.
 */
export const pictureSourceSchema = z
  .object({ at: z.string().min(1).max(80), url: z.string().max(200_000) })
  .strict();
export type PictureSource = z.infer<typeof pictureSourceSchema>;

/** The picture itself, drawn again on white, for an AI that can see. */
export const pictureSchema = z
  .object({
    at: z.string().min(1).max(80),
    type: z.enum(["image/png", "image/jpeg"]),
    data: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/),
  })
  .strict();
export type Picture = z.infer<typeof pictureSchema>;

export const pictureUrl = (p: Picture) => `data:${p.type};base64,${p.data}`;
export const pictureLabel = (p: Picture) => `Picture: ${p.at}`;
