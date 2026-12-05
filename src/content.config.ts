import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const events = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/events' }),
  schema: ({ image }) => z.object({
    title: z.string(),
    summary: z.string(),
    description: z.string(),
    seoTitle: z.string(),
    seoDescription: z.string(),
    status: z.enum(['ongoing', 'finished']),
    highlighted: z.boolean().default(false),
    category: z.string(),
    startDate: z.coerce.date(),
    endDate: z.coerce.date().optional(),
    venue: z.string(),
    city: z.string(),
    region: z.string().default('Jawa Barat'),
    country: z.string().default('ID'),
    cover: image(),
    coverAlt: z.string(),
    brandLogo: image().optional(),
    publishedAt: z.coerce.date().optional(),
    updatedAt: z.coerce.date().optional(),
    structuredData: z.enum(['Article', 'Event']).default('Article'),
    focusTitle: z.string().optional(),
    focusValue: z.string().optional(),
    focusUnit: z.string().optional(),
    focusDescription: z.string().optional(),
    metrics: z.array(z.object({ value: z.string(), label: z.string() })).default([]),
    program: z.array(z.object({ time: z.string(), title: z.string(), detail: z.string().optional() })).default([]),
  }),
});

export const collections = { events };
