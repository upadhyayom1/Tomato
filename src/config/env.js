import { z } from 'zod';

const schema = z.object({
  PORT: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(65535)),
});

export function readConfig(env) {
  const result = schema.safeParse(env);
  if (!result.success) {
    const fields = result.error.issues.map(issue => issue.path.join('.'));
    throw new Error('Missing or invalid configuration: ' + fields.join(', '));
  }
  return result.data;
}
