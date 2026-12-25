import { z } from 'zod';
export const model = z.string().regex(/^[\w][\w.:/-]{0,99}$/);
// No positional commands, permission switches, config overrides or shell expansion.
export const cliArgs = z
  .array(z.string().min(1).max(100))
  .max(16)
  .superRefine((args, ctx) => {
    for (let i = 0; i < args.length; i++) {
      const flag = args[i];
      if (/^--(?:version|help|verbose|no-color|no-alt-screen)$/.test(flag)) continue;
      if ((flag === '--model' || flag === '-m') && model.safeParse(args[++i]).success) continue;
      ctx.addIssue({ code: 'custom', message: 'Invalid CLI option' });
    }
  });
