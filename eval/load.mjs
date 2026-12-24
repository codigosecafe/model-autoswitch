// Node 22.15+ resolve os imports TypeScript sem extensão usados pelo Claude Code.
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('.') && ctx.parentURL) for (const ext of ['.ts', '/index.ts']) {
      const p = resolve(dirname(fileURLToPath(ctx.parentURL)), spec + ext)
      if (existsSync(p)) return next(pathToFileURL(p).href, ctx)
    }
    return next(spec, ctx)
  },
})
