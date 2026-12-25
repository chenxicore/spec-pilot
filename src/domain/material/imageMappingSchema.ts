import { z } from "zod";

export const imageMappingSchema = z.object({
  title: z.string().trim().min(1).max(120),
  category: z.string().trim().min(1).max(60),
  gallery: z.string().trim().min(1).max(120),
  order: z.number().int().min(0).max(9999),
  alt: z.string().trim().min(1).max(300),
  source: z.string().trim().min(1).max(500),
  kind: z.enum(["photograph", "illustration", "generated"])
}).strict();
