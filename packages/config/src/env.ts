/** Runtime validation is lazy so configuration failures can return redacted HTTP errors. */
import { z } from 'zod';

const envSchema = z.object({
  GROQ_API_KEY: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  AI_PROVIDER: z.enum(['groq', 'anthropic', 'gemini']).default('gemini'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().trim().min(1).default('gemini-3.5-flash-lite'),
  ANTHROPIC_MODEL: z.string().min(1).default('claude-sonnet-4-6'),
  OPENAI_API_KEY: z.string().optional(),
  DATABASE_URL: z.string().url().refine(v => /^postgres(ql)?:\/\//.test(v)),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  NEXT_PUBLIC_APP_URL: z.string().url().default('http://localhost:3000'),
}).superRefine((value, context) => {
  const keys = value.AI_PROVIDER === 'gemini' ? ['GEMINI_API_KEY'] as const : value.AI_PROVIDER === 'anthropic' ? ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY'] as const : ['GROQ_API_KEY', 'OPENAI_API_KEY'] as const;
  for (const key of keys) if (!value[key]?.trim()) context.addIssue({ code: 'custom', path: [key], message: 'Required for selected provider' });
});

export type Env = z.infer<typeof envSchema>;

/** Returns names only. Never return Zod inputs, URLs, keys or exception messages. */
export function configurationIssues(source: Record<string, string | undefined> = process.env): string[] {
  const result = envSchema.safeParse(source);
  return result.success ? [] : Array.from(new Set(result.error.issues.map(issue => String(issue.path[0]))));
}

export const env = new Proxy({} as Env, {
  get(_target, key) {
    const parsed = envSchema.safeParse(process.env);
    if (!parsed.success) throw new Error(`Nimbus configuration required: ${configurationIssues().join(', ')}`);
    return Reflect.get(parsed.data, key);
  },
});
